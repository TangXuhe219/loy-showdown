# -*- coding: utf-8 -*-
"""ADR-116 第二段 + ADR-201 扩展：版本调整已应用变更 → 落地仓库种子数据（单一真相源回灌）。

输入：GET /admin/patch-notes/{id}/applied-changes 的响应 JSON 文件
      （管理端浏览器打开该端点，把响应保存为 changes.json）。
      每条 change 按 entry_type 分派（旧契约导出无 entry_type 键 → 按 stat）：
      - stat:     {form_uid, field, old_value, new_value}
      - skill:    {skill_name, field(cost|power), old_value, new_value}
      - learnset: {form_uid, skill_name}
      - bloodline: {form_uid, skill_name(新), old_value(旧技能名), new_value}

动作（全部带「旧值/旧技能在位」锚定校验，冲突不写、只报告——与生产 apply-dex 同款安全锚）：
  1. seed.db + seed_rust.db（两库列名画像不同，见 DB_PROFILES）：
     - stat → pet_forms 六维；skill → skills 能耗/威力列；
     - learnset → pet_form_skills 插入 level_up 行（已存在 = 幂等）；
     - bloodline → 血脉槽技能引用替换（learn_method='bloodline'）。
  2. pets.json（assets/seed_data + web-app/desktop-app public 副本，顶层 {'pets': [...]} 形状）：
     - stat → forms[].base_stats；learnset → skills[] 追加；bloodline → skills[] 替换。
  3. skills.json（assets/seed_data）：cost.base / power 锚定同步。
  4. bloodline_index.json：仅当对应条目 bloodline_moves 里旧技能名在位时替换——
     该索引与 pet_form_skills 血脉池非同源（历史通用池），锚定不中 = 跳过并报告，不盲写。
  5. bump_seed_version --auto（种子版本键自动 +1）。

用法：
  python tools/apply_patch_notes_to_seed.py changes.json
  python tools/apply_patch_notes_to_seed.py changes.json --dry-run
"""
import argparse
import json
import sqlite3
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEED_DBS = [ROOT / "assets" / "seed_data" / "seed.db", ROOT / "assets" / "seed_data" / "seed_rust.db"]
PETS_JSONS = [
    ROOT / "assets" / "seed_data" / "pets.json",
    ROOT / "desktop" / "web" / "packages" / "web-app" / "public" / "data" / "pets.json",
    ROOT / "desktop" / "web" / "packages" / "desktop-app" / "public" / "data" / "pets.json",
]
SKILLS_JSON = ROOT / "assets" / "seed_data" / "skills.json"
BLOODLINE_INDEX_JSON = ROOT / "assets" / "seed_data" / "bloodline_index.json"
FIELDS = {"hp", "attack", "magic_attack", "defense", "magic_defense", "speed"}

# 两库列名画像：seed.db 用全名列 + uid 引用；seed_rust.db（FFI 精简库）skills 用
# cost/power 列、pet_form_skills 用整型 form_id/skill_id（= pet_forms.id / skills.id 即 game id）。
DB_PROFILES = {
    "seed.db": {
        "skill_col": {"cost": "cost_base", "power": "power_value"},
        "pfs_form_col": "pet_form_uid",
        "pfs_skill_col": "skill_uid",
        "pfs_skill_by": "uid",  # 技能引用 = skills.skill_uid（TEXT）
    },
    "seed_rust.db": {
        "skill_col": {"cost": "cost", "power": "power"},
        "pfs_form_col": "form_id",
        "pfs_skill_col": "skill_id",
        "pfs_skill_by": "game_id",  # 技能引用 = skills.id（整型 game id）
    },
}
# skills.category → bloodline_index.move_category 词表（未覆盖类别保守沿用被替换槽位原值）。
MOVE_CATEGORY_MAP = {"physical": "Physical Attack", "magical": "Magic Attack"}


def profile_of(db_path: Path) -> dict:
    return DB_PROFILES.get(db_path.name, DB_PROFILES["seed.db"])


def load_pets_forms(path: Path) -> dict:
    """form_uid → (pet_name, form_name)；不存在返回空表。"""
    if not path.exists():
        return {}
    db = sqlite3.connect(str(path))
    try:
        return {
            r[0]: (r[1] or "", r[2] or "")
            for r in db.execute("SELECT form_uid, pet_name, form_name FROM pet_forms")
        }
    finally:
        db.close()


def load_skill_lookup(db_path: Path) -> dict:
    """name → (skill_uid, game_skill_id, category, cost_base, power_value)。"""
    db = sqlite3.connect(str(db_path))
    try:
        return {
            r[0]: (r[1], r[2], r[3], r[4], r[5])
            for r in db.execute(
                "SELECT name, skill_uid, game_skill_id, category, cost_base, power_value FROM skills"
            )
        }
    finally:
        db.close()


def iter_pet_forms(data) -> list:
    """pets.json 顶层形状适配：{'pets': [...]} / 裸 list / {id: family} → 全部 form dict 列表。
    （历史实现只认 dict.values() 形状，{'pets': [...]} 时 by_uid 恒空导致锚定全冲突——
    2026-10 实测修复。）"""
    if isinstance(data, dict):
        fams = data.get("pets") if isinstance(data.get("pets"), list) else list(data.values())
    else:
        fams = data
    out = []
    for fam in fams:
        if isinstance(fam, dict):
            out.extend(f for f in fam.get("forms", []) if isinstance(f, dict))
    return out


# ───────────────────────── stat：pet_forms 六维（ADR-116 原逻辑） ─────────────────────────

def apply_stat_to_db(db_path: Path, changes: list, dry: bool) -> tuple:
    """返回 (applied, conflict, 冲突明细)。列名出自 FIELDS 白名单，值走参数绑定。"""
    if not db_path.exists():
        return 0, 0, [f"[跳过] {db_path.name} 不存在"]
    db = sqlite3.connect(str(db_path))
    applied = conflict = 0
    conflicts: list = []
    try:
        cur = db.cursor()
        for ch in changes:
            field = ch.get("field", "")
            if field not in FIELDS:
                continue
            form_uid = ch.get("form_uid", "")
            old_v = int(ch["old_value"])
            new_v = int(ch["new_value"])
            row = cur.execute(
                f"SELECT {field} FROM pet_forms WHERE form_uid = ?", (form_uid,)
            ).fetchone()
            if row is None:
                conflicts.append(f"{db_path.name}: form_uid={form_uid} 不存在")
                continue
            if row[0] != old_v:
                conflicts.append(
                    f"{db_path.name}: form_uid={form_uid} {field} 当前 {row[0]} ≠ 公告旧值 {old_v}"
                )
                conflict += 1
                continue
            if row[0] == new_v:
                continue  # 幂等：已是新值
            if not dry:
                cur.execute(
                    f"UPDATE pet_forms SET {field} = ? WHERE form_uid = ?", (new_v, form_uid)
                )
            applied += 1
        if not dry:
            db.commit()
    finally:
        db.close()
    return applied, conflict, conflicts


def apply_stat_to_pets_json(pets_path: Path, changes: list, dry: bool) -> tuple:
    """pets.json forms[].base_stats 同步（按 form_uid；返回 applied/conflict）。"""
    if not pets_path.exists():
        print(f"[跳过] {pets_path} 不存在")
        return 0, 0
    data = json.loads(pets_path.read_text(encoding="utf-8"))
    by_uid = {f.get("form_uid"): f for f in iter_pet_forms(data)}
    applied = conflict = 0
    for ch in changes:
        field = ch.get("field", "")
        if field not in FIELDS:
            continue
        f = by_uid.get(ch.get("form_uid", ""))
        if f is None:
            conflict += 1
            continue
        stats = f.get("base_stats") or {}
        if int(stats.get(field, -1)) != int(ch["old_value"]):
            conflict += 1
            continue
        if int(stats.get(field, -1)) == int(ch["new_value"]):
            continue  # 幂等
        stats[field] = int(ch["new_value"])
        f["base_stats"] = stats
        applied += 1
    if applied and not dry:
        pets_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return applied, conflict


# ───────────────────────── skill：skills 数值列（ADR-201） ─────────────────────────

def apply_skill_to_db(db_path: Path, changes: list, dry: bool) -> tuple:
    if not db_path.exists():
        return 0, 0, [f"[跳过] {db_path.name} 不存在"]
    prof = profile_of(db_path)
    applied = conflict = 0
    conflicts: list = []
    db = sqlite3.connect(str(db_path))
    try:
        cur = db.cursor()
        for ch in changes:
            col = prof["skill_col"].get(ch.get("field", ""))
            if col is None:
                continue
            name = ch.get("skill_name", "")
            old_v = int(ch["old_value"])
            new_v = int(ch["new_value"])
            row = cur.execute(
                f"SELECT {col} FROM skills WHERE name = ?", (name,)
            ).fetchone()
            if row is None:
                conflicts.append(f"{db_path.name}: 技能「{name}」不存在")
                continue
            cur_v = row[0] if row[0] is not None else 0
            if cur_v != old_v:
                conflicts.append(
                    f"{db_path.name}: 技能「{name}」{col} 当前 {row[0]} ≠ 公告旧值 {old_v}"
                )
                conflict += 1
                continue
            if cur_v == new_v:
                continue  # 幂等
            if not dry:
                cur.execute(
                    f"UPDATE skills SET {col} = ? WHERE name = ?", (new_v, name)
                )
            applied += 1
        if not dry:
            db.commit()
    finally:
        db.close()
    return applied, conflict, conflicts


def apply_skill_to_skills_json(changes: list, dry: bool) -> tuple:
    if not SKILLS_JSON.exists():
        print(f"[跳过] {SKILLS_JSON} 不存在")
        return 0, 0
    data = json.loads(SKILLS_JSON.read_text(encoding="utf-8"))
    items = data["skills"] if isinstance(data, dict) and "skills" in data else data
    by_name = {s.get("name"): s for s in items if isinstance(s, dict)}
    applied = conflict = 0
    for ch in changes:
        key = ch.get("field", "")
        s = by_name.get(ch.get("skill_name", ""))
        if s is None:
            conflict += 1
            continue
        if key == "cost":
            cost = s.get("cost") or {}
            if int(cost.get("base", -1)) != int(ch["old_value"]):
                conflict += 1
                continue
            if int(cost.get("base", -1)) == int(ch["new_value"]):
                continue
            cost["base"] = int(ch["new_value"])
            s["cost"] = cost
        elif key == "power":
            cur_v = s.get("power")
            if cur_v is None or int(cur_v) != int(ch["old_value"]):
                conflict += 1
                continue
            if int(cur_v) == int(ch["new_value"]):
                continue
            s["power"] = int(ch["new_value"])
        else:
            continue
        applied += 1
    if applied and not dry:
        SKILLS_JSON.write_text(
            json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    return applied, conflict


# ─────────────────── learnset / bloodline：pet_form_skills（ADR-201，双库画像） ───────────────────

def _pfs_refs(cur, prof: dict, form_uid: str, skill_names: list) -> tuple:
    """解析 pet_form_skills 引用三件套：(form_ref, {name: skill_ref}, 冲突消息列表)。
    seed.db：form_ref = form_uid、技能引用 = skills.skill_uid；
    seed_rust.db：form_ref = pet_forms.id（整型）、技能引用 = skills.id（game id）。"""
    msgs: list = []
    if prof["pfs_skill_by"] == "game_id":
        row = cur.execute(
            "SELECT id FROM pet_forms WHERE form_uid = ?", (form_uid,)
        ).fetchone()
    else:
        row = cur.execute(
            "SELECT 1 FROM pet_forms WHERE form_uid = ?", (form_uid,)
        ).fetchone()
    if row is None:
        return None, {}, [f"form_uid={form_uid} 不存在"]
    form_ref = row[0] if prof["pfs_skill_by"] == "game_id" else form_uid
    refs: dict = {}
    for name in skill_names:
        if not name:
            continue
        col = "id" if prof["pfs_skill_by"] == "game_id" else "skill_uid"
        srow = cur.execute(f"SELECT {col} FROM skills WHERE name = ?", (name,)).fetchone()
        if srow is None:
            msgs.append(f"技能「{name}」不存在")
        else:
            refs[name] = srow[0]
    return form_ref, refs, msgs


def apply_learnset_to_db(db_path: Path, changes: list, dry: bool) -> tuple:
    if not db_path.exists():
        return 0, 0, [f"[跳过] {db_path.name} 不存在"]
    prof = profile_of(db_path)
    fcol, scol = prof["pfs_form_col"], prof["pfs_skill_col"]
    applied = conflict = 0
    conflicts: list = []
    db = sqlite3.connect(str(db_path))
    try:
        cur = db.cursor()
        for ch in changes:
            form_ref, refs, msgs = _pfs_refs(
                cur, prof, ch.get("form_uid", ""), [ch.get("skill_name", "")]
            )
            if msgs or ch.get("skill_name", "") not in refs:
                conflicts.extend(f"{db_path.name}: {m}" for m in msgs)
                conflict += 1
                continue
            sref = refs[ch["skill_name"]]
            if cur.execute(
                f"SELECT 1 FROM pet_form_skills WHERE {fcol} = ? AND {scol} = ?",
                (form_ref, sref),
            ).fetchone() is not None:
                continue  # 幂等：任一 learn_method 已挂
            if not dry:
                cur.execute(
                    f"INSERT INTO pet_form_skills ({fcol}, {scol}, learn_method, learn_level)"
                    " VALUES (?, ?, 'level_up', NULL)",
                    (form_ref, sref),
                )
            applied += 1
        if not dry:
            db.commit()
    finally:
        db.close()
    return applied, conflict, conflicts


def apply_bloodline_to_db(db_path: Path, changes: list, dry: bool) -> tuple:
    if not db_path.exists():
        return 0, 0, [f"[跳过] {db_path.name} 不存在"]
    prof = profile_of(db_path)
    fcol, scol = prof["pfs_form_col"], prof["pfs_skill_col"]
    applied = conflict = 0
    conflicts: list = []
    db = sqlite3.connect(str(db_path))
    try:
        cur = db.cursor()
        for ch in changes:
            old_name = (ch.get("old_value") or "").strip()
            new_name = (ch.get("new_value") or ch.get("skill_name") or "").strip()
            form_ref, refs, msgs = _pfs_refs(
                cur, prof, ch.get("form_uid", ""), [old_name, new_name]
            )
            if msgs or old_name not in refs or new_name not in refs:
                conflicts.extend(f"{db_path.name}: {m or f'{old_name}→{new_name} 引用解析失败'}" for m in msgs)
                conflict += 1
                continue
            old_ref, new_ref = refs[old_name], refs[new_name]
            if cur.execute(
                f"SELECT 1 FROM pet_form_skills WHERE {fcol} = ? AND {scol} = ?"
                " AND learn_method = 'bloodline'",
                (form_ref, new_ref),
            ).fetchone() is not None:
                continue  # 幂等：已是新技能
            n = (
                cur.execute(
                    f"UPDATE pet_form_skills SET {scol} = ? WHERE {fcol} = ?"
                    f" AND {scol} = ? AND learn_method = 'bloodline'",
                    (new_ref, form_ref, old_ref),
                ).rowcount
                if not dry
                else 1
            )
            if n == 0:
                conflicts.append(
                    f"{db_path.name}: 血脉槽未见旧技能「{old_name}」（池与公告版本错位）"
                )
                conflict += 1
                continue
            applied += 1
        if not dry:
            db.commit()
    finally:
        db.close()
    return applied, conflict, conflicts


def apply_learnset_to_pets_json(pets_path: Path, changes: list, skill_lookup: dict, dry: bool) -> tuple:
    if not pets_path.exists():
        print(f"[跳过] {pets_path} 不存在")
        return 0, 0
    data = json.loads(pets_path.read_text(encoding="utf-8"))
    by_uid = {f.get("form_uid"): f for f in iter_pet_forms(data)}
    applied = conflict = 0
    for ch in changes:
        skill = skill_lookup.get(ch.get("skill_name", ""))
        f = by_uid.get(ch.get("form_uid", ""))
        if skill is None or f is None:
            conflict += 1
            continue
        game_id = skill[1]
        skills = f.setdefault("skills", [])
        if any(isinstance(s, dict) and s.get("skill_id") == game_id for s in skills):
            continue  # 幂等
        skills.append({"skill_id": game_id, "learn_method": "level_up", "learn_level": None})
        applied += 1
    if applied and not dry:
        pets_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return applied, conflict


def apply_bloodline_to_pets_json(pets_path: Path, changes: list, skill_lookup: dict, dry: bool) -> tuple:
    if not pets_path.exists():
        print(f"[跳过] {pets_path} 不存在")
        return 0, 0
    data = json.loads(pets_path.read_text(encoding="utf-8"))
    by_uid = {f.get("form_uid"): f for f in iter_pet_forms(data)}
    applied = conflict = 0
    for ch in changes:
        old_name = (ch.get("old_value") or "").strip()
        new_name = (ch.get("new_value") or ch.get("skill_name") or "").strip()
        old_skill, new_skill = skill_lookup.get(old_name), skill_lookup.get(new_name)
        f = by_uid.get(ch.get("form_uid", ""))
        if old_skill is None or new_skill is None or f is None:
            conflict += 1
            continue
        old_gid, new_gid = old_skill[1], new_skill[1]
        hit = False
        for s in f.setdefault("skills", []):
            if not isinstance(s, dict) or s.get("learn_method") != "bloodline":
                continue
            if s.get("skill_id") == new_gid:
                hit = True  # 幂等
                break
            if s.get("skill_id") == old_gid:
                s["skill_id"] = new_gid
                hit = True
                applied += 1
                break
        if not hit:
            conflict += 1
    if applied and not dry:
        pets_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return applied, conflict


def apply_bloodline_to_index(changes: list, forms_by_uid: dict, skill_lookup: dict, dry: bool) -> tuple:
    """bloodline_index.json 锚定替换：条目按 pet_name+form 匹配（form_name 空 ↔ 'default'），
    moves 里旧技能名在位才替换；不中 = 报告跳过（索引池与 pet_form_skills 非同源，不盲写）。"""
    if not BLOODLINE_INDEX_JSON.exists():
        print(f"[跳过] {BLOODLINE_INDEX_JSON} 不存在")
        return 0, 0
    data = json.loads(BLOODLINE_INDEX_JSON.read_text(encoding="utf-8"))
    applied = missed = 0
    for ch in changes:
        new_name = (ch.get("new_value") or ch.get("skill_name") or "").strip()
        new_skill = skill_lookup.get(new_name)
        pet = forms_by_uid.get(ch.get("form_uid", ""))
        if new_skill is None or pet is None:
            missed += 1
            continue
        pet_name, form_name = pet
        index_form = form_name if form_name else "default"
        entry = next(
            (
                e
                for e in data
                if isinstance(e, dict)
                and e.get("pet_name") == pet_name
                and (e.get("form") or "default") == index_form
            ),
            None,
        )
        if entry is None:
            missed += 1
            continue
        hit = False
        for m in entry.get("bloodline_moves", []):
            if isinstance(m, dict) and m.get("move_name") == (ch.get("old_value") or "").strip():
                m["move_id"] = new_skill[1]
                m["move_name"] = new_name
                m["energy_cost"] = new_skill[3]
                m["power"] = new_skill[4]
                mapped = MOVE_CATEGORY_MAP.get(new_skill[2] or "")
                if mapped:
                    m["move_category"] = mapped
                hit = True
                applied += 1
                break
        if not hit:
            missed += 1
    if applied and not dry:
        BLOODLINE_INDEX_JSON.write_text(
            json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    if missed:
        print(
            f"  [提示] bloodline_index.json 有 {missed} 条锚定未中"
            "（索引血脉池与 pet_form_skills 非同源，未写入；如需同步请人工核对）"
        )
    return applied, missed


# ───────────────────────── 入口 ─────────────────────────

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("changes_file", help="applied-changes 响应 JSON 文件")
    ap.add_argument("--dry-run", action="store_true", help="只校验不写入")
    args = ap.parse_args()

    changes = json.loads(Path(args.changes_file).read_text(encoding="utf-8")).get("changes", [])
    by_type: dict = {}
    for ch in changes:
        by_type.setdefault(ch.get("entry_type") or "stat", []).append(ch)
    print(
        f"已应用变更 {len(changes)} 条："
        + "，".join(f"{k}={len(v)}" for k, v in sorted(by_type.items()))
    )
    if not changes:
        print("[OK] 无可落地变更")
        return 0
    unknown = set(by_type) - {"stat", "skill", "learnset", "bloodline"}
    if unknown:
        print(f"[警告] 未知 entry_type {sorted(unknown)} 不处理")

    stats, skills, learns, bloods = (
        by_type.get("stat", []),
        by_type.get("skill", []),
        by_type.get("learnset", []),
        by_type.get("bloodline", []),
    )

    # 技能查找表 / form 元数据取自 seed.db（id/uid 双值齐全）。
    skill_lookup = load_skill_lookup(SEED_DBS[0])
    forms_by_uid = load_pets_forms(SEED_DBS[0])

    total_applied = total_conflict = 0

    # stat
    for db_path in SEED_DBS:
        a, c, msgs = apply_stat_to_db(db_path, stats, args.dry_run)
        print(f"[stat] {db_path.name}: applied={a} conflict={c}")
        for m in msgs:
            print(f"  {m}")
        total_applied += a
        total_conflict += c
    for pj in PETS_JSONS:
        a, c = apply_stat_to_pets_json(pj, stats, args.dry_run)
        print(f"[stat] {pj.name}: applied={a} conflict={c}")
        total_applied += a
        total_conflict += c

    # skill 数值
    for db_path in SEED_DBS:
        a, c, msgs = apply_skill_to_db(db_path, skills, args.dry_run)
        print(f"[skill] {db_path.name}: applied={a} conflict={c}")
        for m in msgs:
            print(f"  {m}")
        total_applied += a
        total_conflict += c
    a, c = apply_skill_to_skills_json(skills, args.dry_run)
    print(f"[skill] skills.json: applied={a} conflict={c}")
    total_applied += a
    total_conflict += c

    # learnset
    for db_path in SEED_DBS:
        a, c, msgs = apply_learnset_to_db(db_path, learns, args.dry_run)
        print(f"[learnset] {db_path.name}: applied={a} conflict={c}")
        for m in msgs:
            print(f"  {m}")
        total_applied += a
        total_conflict += c
    for pj in PETS_JSONS:
        a, c = apply_learnset_to_pets_json(pj, learns, skill_lookup, args.dry_run)
        print(f"[learnset] {pj.name}: applied={a} conflict={c}")
        total_applied += a
        total_conflict += c

    # bloodline
    for db_path in SEED_DBS:
        a, c, msgs = apply_bloodline_to_db(db_path, bloods, args.dry_run)
        print(f"[bloodline] {db_path.name}: applied={a} conflict={c}")
        for m in msgs:
            print(f"  {m}")
        total_applied += a
        total_conflict += c
    for pj in PETS_JSONS:
        a, c = apply_bloodline_to_pets_json(pj, bloods, skill_lookup, args.dry_run)
        print(f"[bloodline] {pj.name}: applied={a} conflict={c}")
        total_applied += a
        total_conflict += c
    a, missed = apply_bloodline_to_index(bloods, forms_by_uid, skill_lookup, args.dry_run)
    print(f"[bloodline] bloodline_index.json: applied={a} 锚定未中={missed}")

    if args.dry_run:
        print("[dry-run] 未写入")
        return 0
    if total_applied:
        subprocess.run(
            [sys.executable, str(ROOT / "tools" / "bump_seed_version.py"), "--auto"],
            check=False,
        )
    print(f"\n汇总: applied={total_applied} conflict={total_conflict}")
    if total_conflict:
        print("[DIFF] 存在冲突——人工核对后单独处理（未写入）")
        return 1
    print("[OK] 种子数据已同步（记得重新分发：build_data_package.py / web 部署）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
