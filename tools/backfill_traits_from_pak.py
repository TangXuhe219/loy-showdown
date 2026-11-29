#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 pak 配置回填特性（traits 表 + pet_forms.trait_uid/trait_name）缺口。

**为什么存在**（2026-11-22 补 62 个图鉴形态缺口）：`import_bindata_v37.py` 按
PETBASE 插入新形态时，`trait_uid` / `trait_name` 一律写 NULL（T3.3 阶段留给
独立回填）。补进来的 73 行图鉴形态引用了 32 个特性，其中 13 个在 traits 表里
根本不存在（守望者 / 幸福铃音 / 相争 / 盛宴 / 贪得无厌 / 噼啪噼啪！/ 齐鸣 /
蒸汽革命 / 月相 / 深层侵蚀 / 烈冰钻 / 一意孤行 / ？？？）——不补则 UI 特性
空白、按 trait_uid 判别的引擎实现也拿不到身份。

数据口径（L1-016 / L1-019）：
- 特性 id 与名称 = pak `PETBASE_CONF.pet_feature` → `SKILL_CONF[<id>].name/desc`
  （游戏自己的配置，与协议/图鉴同一 id 空间）；
- `trait_uid` 现有 263 行为历史值（来源不可复算），**新行**按确定性规则生成：
  `sha256("<trait_id>|<trait_name>")[:16]`，与现有 16 位十六进制形态一致；
  该规则及「13 个新特性引擎侧尚无实现」一并登记数据债（DBT-DATA-*）；
- `icon_id` 本批留 NULL（特性图标另由 pak FeatureIcon 提取，登记待办）；
- 只 INSERT traits 缺行、只 UPDATE pet_forms 中 trait_uid 为 NULL 的行，幂等。

用法：
    python tools/backfill_traits_from_pak.py --dry-run
    python tools/backfill_traits_from_pak.py
    python tools/backfill_traits_from_pak.py --bindata <BinDataCompressed> --db <sqlite>
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / ".dev_data" / "loy_showdown.sqlite"
DEFAULT_BINDATA = Path(r"D:/pak_unpack_test/parsed_s5d/NRC/Content/ScriptC/Data/Bin/BinDataCompressed")


def load_rows(bindata_dir: Path, filename: str) -> dict:
    path = Path(bindata_dir) / filename
    if not path.exists():
        raise SystemExit(f"BinData 缺表: {path}")
    doc = json.loads(path.read_text(encoding="utf-8"))
    rows = doc.get("RocoDataRows") if isinstance(doc, dict) else None
    if not isinstance(rows, dict):
        raise SystemExit(f"结构非预期（缺 RocoDataRows）：{path}")
    return rows


def compute_trait_uid(trait_id: int, trait_name: str) -> str:
    """新特性 uid：确定性 hash（与现有 16 位十六进制形态一致）。"""
    return hashlib.sha256(f"{trait_id}|{trait_name}".encode("utf-8")).hexdigest()[:16]


def main() -> int:
    ap = argparse.ArgumentParser(description="从 pak 回填特性缺口（traits + pet_forms）")
    ap.add_argument("--db", default=str(DEFAULT_DB), help=f"SQLite 路径（默认 {DEFAULT_DB}）")
    ap.add_argument("--bindata", default=str(DEFAULT_BINDATA), help="BinData 目录")
    ap.add_argument("--dry-run", action="store_true", help="只统计不写入")
    args = ap.parse_args()

    bindata = Path(args.bindata)
    petbase = load_rows(bindata, "PETBASE_CONF.json")
    skills = load_rows(bindata, "SKILL_CONF.json")

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 待补形态：trait_uid 为空的行（本轮新增/历史缺口），按 game_pet_id 找 pet_feature
    rows = cur.execute(
        "SELECT form_uid, game_pet_id, pet_name, form_name FROM pet_forms WHERE trait_uid IS NULL"
    ).fetchall()

    # 形态 → 特性 id
    form_trait: dict[str, int] = {}
    unknown: list[str] = []
    for r in rows:
        pdata = petbase.get(str(r["game_pet_id"]))
        if not pdata:
            unknown.append(f"{r['form_uid']} {r['pet_name']}（PETBASE 无 {r['game_pet_id']}）")
            continue
        feature = pdata.get("pet_feature")
        if not feature:
            unknown.append(f"{r['form_uid']} {r['pet_name']}（pet_feature 空）")
            continue
        form_trait[r["form_uid"]] = int(feature)

    # traits 现状
    have_traits = {int(r["trait_id"]) for r in cur.execute("SELECT trait_id FROM traits").fetchall()}
    need_traits: dict[int, dict] = {}
    for feature in sorted(set(form_trait.values())):
        if feature in have_traits:
            continue
        srow = skills.get(str(feature)) or {}
        name = srow.get("name") or ""
        if not name:
            unknown.append(f"特性 {feature}（SKILL_CONF 无名称）")
            continue
        need_traits[feature] = {"name": name, "description": srow.get("description") or srow.get("desc") or ""}

    print(f"pet_forms trait_uid 为空: {len(rows)} 行，可回填 {len(form_trait)} 行")
    print(f"涉及特性 {len(set(form_trait.values()))} 个，traits 需新增 {len(need_traits)} 个")
    for tid, info in need_traits.items():
        print(f"  + {tid} {info['name']}")
    if unknown:
        print("跳过/需人工确认:")
        for u in unknown:
            print(f"  - {u}")

    if args.dry_run:
        print("[dry-run] 未写入")
        return 0

    inserted = 0
    updated = 0
    try:
        conn.execute("BEGIN")
        for tid, info in need_traits.items():
            uid = compute_trait_uid(tid, info["name"])
            cur.execute(
                "INSERT INTO traits (trait_id, trait_uid, trait_name, description, icon_id, is_effect_container)"
                " VALUES (?, ?, ?, ?, NULL, 0)",
                (tid, uid, info["name"], info["description"]),
            )
            inserted += cur.rowcount
        # 回填 pet_forms（只补 NULL，不覆盖既有）
        for form_uid, feature in form_trait.items():
            info_name = (skills.get(str(feature)) or {}).get("name")
            tr = cur.execute(
                "SELECT trait_uid, trait_name FROM traits WHERE trait_id = ?", (feature,)
            ).fetchone()
            uid = tr["trait_uid"] if tr else compute_trait_uid(feature, info_name or "")
            tname = tr["trait_name"] if tr else (info_name or "")
            cur.execute(
                "UPDATE pet_forms SET trait_uid = ?, trait_name = ?"
                " WHERE form_uid = ? AND trait_uid IS NULL",
                (uid, tname, form_uid),
            )
            updated += cur.rowcount
        conn.commit()
    except Exception as exc:  # noqa: BLE001 —— 单事务，异常必须整体回滚
        conn.execute("ROLLBACK")
        print(f"写入失败，已回滚: {exc}", file=sys.stderr)
        return 1
    finally:
        conn.close()

    print(f"traits 新增 {inserted} 行，pet_forms 回填 {updated} 行")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
