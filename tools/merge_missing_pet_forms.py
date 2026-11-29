#!/usr/bin/env python3
"""补录「DB 有、客户端 pets.json 缺」的形态（2026-11-14 局13 实机取证）。

局13 实机：敌方冥古龙（conf 3798 / form 3797002）面板「未识别」、技能面全空。
取证：seed_rust.db 的 pet_forms.game_pet_id=3798 有（冥古龙 ghost/dragon，
trait 恶龙的奢望，45 条可学技能）；服务端 conf_form_map.json 也有；
客户端 assets/seed_data/pets.json 没有 —— 客户端 628 conf vs DB 652，
整批 28 个 S5 新形态缺失。⇒ 数据缺口（非解析问题），面板无键可查。

⚠️ 2026-11-19 修正（本工具首版的两个缺陷，导致 28 个形态被重复登记）：
1. 判「缺」的键必须是 **form_uid**，不是 game_base_conf_id。首版用 conf 判缺，
   而老导出行的 game_base_conf_id 可能为 null 或旧号（S5 改号，如冥古龙 3626→3798），
   ⇒ 形态明明在客户端也被判「缺」，整批重复追加（form 663~690 与 409/636~662 成对重复）。
   conf 的正确修法是**按 form_uid 回填/校正**（DB game_pet_id 为权威源），不是补形态。
2. 新形态的归属 pet 按「pokedex_no == pet.id」确定，不能取同 family_id 的最后一个 pet
   （首版把 form672「乐乐鲨」塞进了 pet478「阿瓦鲨」名下）。

口径：来源唯一 = seed_rust.db；只补缺（按 form_uid）；conf 按 uid 回填/校正；
真新增形态补线性最小进化链（完整链由原导出器生成，见 DBT-DATA-061）；幂等。

用法：python tools/merge_missing_pet_forms.py [--dry-run]
"""

from __future__ import annotations

import argparse
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "assets" / "seed_data" / "seed_rust.db"
CLIENT = ROOT / "assets" / "seed_data" / "pets.json"

ROMAN = ["I", "II", "III", "IV", "V", "VI"]


def load_forms(con: sqlite3.Connection) -> list[dict]:
    cur = con.cursor()
    cur.execute("SELECT * FROM pet_forms")
    cols = [d[0] for d in cur.description or []]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def load_traits(con: sqlite3.Connection) -> dict[str, dict]:
    cur = con.cursor()
    cur.execute("SELECT * FROM traits")
    cols = [d[0] for d in cur.description or []]
    out: dict[str, dict] = {}
    for values in cur.fetchall():
        r = dict(zip(cols, values))
        uid = r.get("trait_uid")
        if not uid:
            continue
        out[uid] = {
            "id": r.get("id"),
            "name": r.get("name"),
            "description": r.get("description"),
            "icon_id": r.get("icon_id"),
            "is_effect_container": bool(r.get("is_effect_container")),
            "trait_uid": uid,
        }
    return out


def load_skills(con: sqlite3.Connection, form_id: int) -> list[dict]:
    cur = con.cursor()
    cur.execute("SELECT * FROM pet_form_skills WHERE form_id = ? ORDER BY id", (form_id,))
    cols = [d[0] for d in cur.description or []]
    out = []
    for values in cur.fetchall():
        r = dict(zip(cols, values))
        out.append({
            "skill_id": r.get("skill_id"),
            "learn_method": r.get("learn_method"),
            "learn_level": r.get("learn_level"),
        })
    return out


def build_form(row: dict, trait: dict | None, skills: list[dict], form_id: int) -> dict:
    return {
        "id": form_id,
        "pokedex_no": row.get("pokedex_no"),
        "form_uid": row.get("form_uid"),
        "pet_name": row.get("pet_name"),
        "form_name": row.get("form_name") or "",
        "form_type": row.get("form_type") or "default",
        "primary_type": row.get("primary_type"),
        "secondary_type": row.get("secondary_type"),
        "base_stats": {
            "hp": row.get("hp"),
            "attack": row.get("attack"),
            "magic_attack": row.get("magic_attack"),
            "defense": row.get("defense"),
            "magic_defense": row.get("magic_defense"),
            "speed": row.get("speed"),
        },
        "trait": trait,
        "trait_uid": row.get("trait_uid"),
        "skills": skills,
        "evolution_stage": row.get("evolution_stage") or 1,
        "evolves_from_id": None,
        "evolution_chain": [],
        "description": row.get("description") or "",
        "has_shiny": bool(row.get("has_shiny")),
        "obtainable": bool(row.get("obtainable")),
        "is_primary_form": bool(row.get("is_primary_form")),
        "sprite_url": row.get("sprite_url") or "",
        "shiny_sprite_url": None,
        "icon_url": row.get("icon_url") or "",
        "bwiki_link": "",
        "game_base_conf_id": row.get("game_pet_id"),
        "height_min": row.get("height_min"),
        "height_max": row.get("height_max"),
        "weight_min": row.get("weight_min"),
        "weight_max": row.get("weight_max"),
        "star_value": row.get("star_value") or 0,
        "review_price": row.get("review_price") or 0,
        "stat_total": row.get("stat_total") or 0,
        "gender_ratio": row.get("gender_ratio") or "",
        "egg_group": row.get("egg_group") or "",
        "talent_list": row.get("talent_list") or "[]",
        "topic_list": row.get("topic_list") or "[]",
    }


def linear_chain(forms: list[dict], current_uid: str) -> list[dict]:
    # 按 form_uid 去重（同一形态不得在链里出现两次），再按 (阶段, id) 排线性阶
    seen: set[str] = set()
    uniq: list[dict] = []
    for f in forms:
        uid = f.get("form_uid")
        if uid and uid in seen:
            continue
        if uid:
            seen.add(uid)
        uniq.append(f)
    ordered = sorted(uniq, key=lambda f: (f.get("evolution_stage") or 1, f.get("id") or 0))
    out = []
    for i, f in enumerate(ordered):
        out.append({
            "branch": 0,
            "sort_order": i,
            "roman": ROMAN[i] if i < len(ROMAN) else str(i + 1),
            "node_name": f.get("pet_name") or "",
            "node_sub": f.get("primary_type") or "",
            "is_current": f.get("form_uid") == current_uid,
            "is_lord": f.get("form_type") == "leader",
            "is_last": i == len(ordered) - 1,
            "bwiki_link": "",
            "avatar_url": f.get("icon_url") or "",
            "shiny_avatar_url": "",
            "evolve_level": "",
            "evolve_condition": "",
            "conn_type": "",
        })
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="补录 DB 有而客户端 pets.json 缺的形态")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not DB.is_file() or not CLIENT.is_file():
        print("缺少输入：db=%s client=%s" % (DB.is_file(), CLIENT.is_file()))
        return 2
    con = sqlite3.connect(str(DB))
    db_rows = [r for r in load_forms(con) if r.get("game_pet_id")]
    traits = load_traits(con)

    data = json.loads(CLIENT.read_text(encoding="utf-8"))
    pets = data.get("pets") or []

    # ① conf 按 form_uid 回填/校正（DB game_pet_id 为权威源；老行 conf 可能为 null 或旧号）
    db_conf = {r["form_uid"]: r["game_pet_id"] for r in db_rows if r.get("form_uid")}
    conf_fixed = 0
    for pet in pets:
        for f in pet.get("forms") or []:
            want = db_conf.get(f.get("form_uid"))
            if isinstance(want, int) and f.get("game_base_conf_id") != want:
                f["game_base_conf_id"] = want
                conf_fixed += 1

    # ② 判「缺」按 form_uid（NOT conf —— 见文件头 2026-11-19 修正）
    have_uids = {f.get("form_uid") for p in pets for f in (p.get("forms") or []) if f.get("form_uid")}
    missing = sorted({r["form_uid"] for r in db_rows if r.get("form_uid")} - have_uids)
    if not missing:
        print("无需补录（按 form_uid 客户端已覆盖 DB 全部形态）；conf 校正 %d 个" % conf_fixed)
        if conf_fixed and not args.dry_run:
            CLIENT.write_text(
                json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n",
                encoding="utf-8",
                newline="",
            )
            print("已写入 %s（conf 校正）" % CLIENT)
        elif conf_fixed:
            print("[dry-run] 未写入")
        return 0

    by_uid = {r["form_uid"]: r for r in db_rows if r.get("form_uid")}
    next_form_id = max((f.get("id") or 0) for p in pets for f in (p.get("forms") or [])) + 1
    by_pet_id = {p.get("id"): p for p in pets}
    added = []
    for uid in missing:
        row = by_uid[uid]
        # 归属：形态所属 pet 的图鉴号 = pokedex_no（form.pokedex_no == pet.id）；
        # 不可退化为「同 family 最后一个 pet」（首版缺陷，见文件头）。
        pet = by_pet_id.get(row.get("pokedex_no"))
        if pet is None:
            print("跳过 uid=%s %s：pokedex_no=%s 不在客户端 pet 表（需原导出器）"
                  % (uid, row.get("pet_name"), row.get("pokedex_no")))
            continue
        form = build_form(row, traits.get(row.get("trait_uid")), load_skills(con, row.get("id")), next_form_id)
        next_form_id += 1
        pet.setdefault("forms", []).append(form)
        added.append((uid, row.get("pet_name"), pet.get("id")))

    added_uids = {a[0] for a in added}
    for pet in pets:
        forms = pet.get("forms") or []
        forms.sort(key=lambda f: (f.get("evolution_stage") or 1, f.get("id") or 0))
        for f in forms:
            if f.get("form_uid") in added_uids:
                f["evolution_chain"] = linear_chain(forms, f.get("form_uid") or "")

    print("conf 校正 %d 个；待补录 %d 个 form_uid，实际补 %d：" % (conf_fixed, len(missing), len(added)))
    for uid, name, pid in added:
        print("  + %s %s (pet %s)" % (uid[:8], name, pid))
    if args.dry_run:
        print("[dry-run] 未写入")
        return 0
    CLIENT.write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
        newline="",
    )
    print("已写入 %s（pets=%d）" % (CLIENT, len(pets)))
    con.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
