#!/usr/bin/env python3
"""修复 pets.json 图鉴进化数据（2026-11-19，进化为「乐乐鲨退化还是乐乐鲨 / 进化形态显示形态名」根因修复）。

背景（一手取证）：
1. 重复登记：tools/merge_missing_pet_forms.py（f069d30）判「客户端缺」用的是
   game_base_conf_id，而老导出行的该字段全为 null ⇒ DB 带 conf 的 28 个形态被整批
   重复追加（同一 form_uid 两行，663~690），且被塞进同 family 的**最后一个** pet
   （如 form672「乐乐鲨」挂到了 pet478「阿瓦鲨」名下）⇒ 图鉴形态切换出现「乐乐鲨」
   选项、进化链出现 [乐乐鲨, 乐乐鲨] 类自指。
2. 多分支压平：pet_evolution_chain 抓取把同页多条分支拉平成一条数组（branch 全 0），
   如乐乐鲨 = [乐乐鲨(I), 阿瓦鲨(II), 乐乐鲨(I), 阿瓦鲨(II)] ⇒ 任何按数组读链的
   消费方都会读到「乐乐鲨 → 阿瓦鲨 → 乐乐鲨」回环。36 个形态命中。
3. 进化来源缺失：链上当前节点前还有上一节点，但 evolves_from_id 为空（variant 形态
   如阿瓦鲨·虎纹鲨的样子 ← 乐乐鲨），5 个旧形态命中 ⇒ 进化链卡退化成「同图鉴号并列」
   兜底，丢了上一阶。
4. 阶段与链不符：链的 is_current 罗马阶标（I/II/III）与 evolution_stage 不一致，
   5 个旧形态命中（variant 形态被标成 stage 1）。

口径：只修数据、不改语义；全部规则可机械判定，不可判定的一律跳过并打印。
幂等：重复执行结果不变。写回后须跑 sync_seed_data.py 同步 public/data 副本。

用法：
    python tools/fix_pet_evolution_data.py [--dry-run]
"""

from __future__ import annotations

import argparse
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT / "assets" / "seed_data" / "pets.json"
DB = ROOT / "assets" / "seed_data" / "seed_rust.db"

ROMAN_STAGE = {"I": 1, "II": 2, "III": 3, "IV": 4, "V": 5}


def first_key(node: dict) -> tuple:
    """分支起点特征：罗马阶标 + 节点名（多分支压平时的重复锚点）。"""
    return (node.get("roman") or "", node.get("node_name") or "")


def dedupe_forms(pets: list[dict]) -> tuple[int, int]:
    """按 form_uid 去重：保留 id 最小（原始导出）行，回填 game_base_conf_id。"""
    by_uid: dict[str, list[tuple[dict, dict]]] = {}
    for pet in pets:
        for form in pet.get("forms") or []:
            uid = form.get("form_uid")
            if uid:
                by_uid.setdefault(uid, []).append((pet, form))
    removed = backfilled = 0
    for uid, rows in by_uid.items():
        if len(rows) < 2:
            continue
        rows.sort(key=lambda r: r[1].get("id") or 0)
        keep_pet, keep = rows[0]
        for pet, dup in rows[1:]:
            if keep.get("game_base_conf_id") is None and isinstance(dup.get("game_base_conf_id"), int):
                keep["game_base_conf_id"] = dup["game_base_conf_id"]
                backfilled += 1
            pet["forms"] = [f for f in pet["forms"] if f is not dup]
            removed += 1
    return removed, backfilled


def split_flattened_chains(pets: list[dict]) -> int:
    """多分支压平拆分：首节点(roman,node_name)再次出现即开新分支。

    只重写 branch / sort_order（is_current / is_last / 条件文本原样保留）。
    """
    fixed = 0
    for pet in pets:
        for form in pet.get("forms") or []:
            chain = form.get("evolution_chain") or []
            if len(chain) < 2:
                continue
            anchor = first_key(chain[0])
            segments: list[list[dict]] = [[]]
            for node in chain:
                if segments[-1] and first_key(node) == anchor:
                    segments.append([])
                segments[-1].append(node)
            if len(segments) < 2:
                continue
            out: list[dict] = []
            changed = False
            for bi, seg in enumerate(segments):
                for si, node in enumerate(seg):
                    if node.get("branch") != bi or node.get("sort_order") != si:
                        changed = True
                    node["branch"] = bi
                    node["sort_order"] = si
                    out.append(node)
            form["evolution_chain"] = out
            if changed:
                fixed += 1
    return fixed


def normalize_stages(pets: list[dict]) -> int:
    """evolution_stage 以自身链的 is_current 罗马阶标为准（链为权威源）。"""
    fixed = 0
    for pet in pets:
        for form in pet.get("forms") or []:
            chain = form.get("evolution_chain") or []
            currents = [n for n in chain if n.get("is_current")]
            if not currents:
                continue
            romans = {n.get("roman") for n in currents}
            if len(romans) != 1:
                continue  # 多分支下当前形态出现在不同阶 ⇒ 不可判定，跳过
            want = ROMAN_STAGE.get(romans.pop())
            if want is None:
                continue
            if (form.get("evolution_stage") or 1) != want:
                form["evolution_stage"] = want
                fixed += 1
    return fixed


def fill_evolves_from(pets: list[dict]) -> tuple[int, list[str]]:
    """evolves_from_id 缺失时，按自身链（当前节点前一节点名）在**同 family** 内定名。

    定名不唯一 / 找不到 ⇒ 跳过并列入报告（禁止猜）。
    """
    # family → 该家族内全部 pet 的非首领形态
    by_family: dict[str, list[dict]] = {}
    for pet in pets:
        fid = pet.get("family_id")
        if not fid:
            continue
        by_family.setdefault(fid, []).extend(pet.get("forms") or [])
    fixed = 0
    skipped: list[str] = []
    for pet in pets:
        fid = pet.get("family_id")
        if not fid:
            continue
        family_forms = by_family.get(fid) or []
        for form in pet.get("forms") or []:
            if form.get("evolves_from_id") is not None:
                continue
            if "leader" in (form.get("form_type") or ""):
                continue
            chain = form.get("evolution_chain") or []
            cur_idx = next((i for i, n in enumerate(chain) if n.get("is_current")), None)
            if cur_idx is None or cur_idx == 0:
                continue
            prev_name = chain[cur_idx - 1].get("node_name") or ""
            if not prev_name:
                skipped.append(f"form {form.get('id')} {form.get('pet_name')}: 上一节点名为空")
                continue
            hits = [
                f for f in family_forms
                if f is not form
                and "leader" not in (f.get("form_type") or "")
                and (f.get("pet_name") or "") == prev_name
            ]
            # 同名多种形态（如「护主犬」默认形态 + 「护主犬·看守麦田的样子」）：
            # 进化来源取**默认形态**（form_type=default 且 form_name 为空），仍不唯一则跳过。
            if len(hits) > 1:
                defaults = [
                    f for f in hits
                    if (f.get("form_type") or "default") == "default" and not (f.get("form_name") or "")
                ]
                if len(defaults) == 1:
                    hits = defaults
            if len(hits) != 1:
                skipped.append(
                    f"form {form.get('id')} {form.get('pet_name')}·{form.get('form_name') or ''}: "
                    f"上一节点「{prev_name}」命中 {len(hits)} 个形态（需唯一）"
                )
                continue
            form["evolves_from_id"] = hits[0]["id"]
            fixed += 1
    return fixed, skipped


def sync_conf_from_db(pets: list[dict]) -> list[tuple]:
    """game_base_conf_id 以 seed_rust.db 的 game_pet_id 为权威源（L1-018 单一真相源）。

    实测 662 个 form_uid 与 DB 1:1；差异只允许两种：客户端 null（回填）、
    客户端旧号（S5 改号，如冥古龙 3626 → 3798，协议帧携带的是新号）⇒ DB 覆盖。
    DB 缺失时跳过（返回空表并提示）。
    """
    if not DB.is_file():
        print("⚠️ 未找到 %s，跳过 conf 同步" % DB)
        return []
    con = sqlite3.connect(str(DB))
    db_conf = {
        uid: conf
        for uid, conf in con.execute("SELECT form_uid, game_pet_id FROM pet_forms WHERE form_uid IS NOT NULL")
        if isinstance(conf, int)
    }
    con.close()
    changed: list[tuple] = []
    for pet in pets:
        for form in pet.get("forms") or []:
            uid = form.get("form_uid")
            want = db_conf.get(uid) if uid else None
            if want is None:
                continue
            have = form.get("game_base_conf_id")
            if have != want:
                changed.append((form.get("id"), form.get("pet_name"), have, want))
                form["game_base_conf_id"] = want
    return changed


def main() -> int:
    ap = argparse.ArgumentParser(description="修复 pets.json 进化数据（去重/分支拆分/来源/阶段）")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not CLIENT.is_file():
        print("缺少输入：%s" % CLIENT)
        return 2
    data = json.loads(CLIENT.read_text(encoding="utf-8"))
    pets = data.get("pets") or []

    removed, backfilled = dedupe_forms(pets)
    conf_changed = sync_conf_from_db(pets)
    split = split_flattened_chains(pets)
    stages = normalize_stages(pets)
    from_fixed, from_skipped = fill_evolves_from(pets)

    # 悬挂引用守卫：任何 evolves_from_id 必须指向现存形态
    alive = {f.get("id") for p in pets for f in (p.get("forms") or [])}
    dangling = [
        (f.get("id"), f.get("evolves_from_id"))
        for p in pets for f in (p.get("forms") or [])
        if f.get("evolves_from_id") is not None and f["evolves_from_id"] not in alive
    ]

    print("去重删除 %d 行，回填 game_base_conf_id %d 个" % (removed, backfilled))
    print("conf 按 DB 权威源校正 %d 个：" % len(conf_changed))
    for fid, name, have, want in conf_changed:
        print("  form %s %s: %s → %s" % (fid, name, have, want))
    print("多分支拆分 %d 个形态的进化链" % split)
    print("阶段归一 %d 个形态" % stages)
    print("回填 evolves_from_id %d 个形态" % from_fixed)
    for line in from_skipped:
        print("  跳过：%s" % line)
    if dangling:
        print("❌ 悬挂 evolves_from_id（引用已删除形态）：%s" % dangling)
        return 3
    if args.dry_run:
        print("[dry-run] 未写入")
        return 0
    CLIENT.write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
        newline="",
    )
    print("已写入 %s（pets=%d forms=%d）" % (CLIENT, len(pets), len(alive)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
