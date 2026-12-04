#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""技能 id 空间一致性闸（DBT-DATA-086 / issue #50 B3）。

判据（默认 FAIL 项）：
  协议 id 空间（< 7_999_000）里，凡 pak `skills_game_conf.json` 存在的 id，
  在 `skills.json` / `seed.db` / `seed_rust.db` / `.dev_data` 四源中的
  （name, type, category, power, cost）必须与 pak 完全一致。
  —— 防「邻行复制 / 只修产物不修源 / 重生成回退」再次发生。

提示项（默认 WARN，`--strict-derived` 转 FAIL）：
  - `skill_scores.json` / `training_reference.json` / server `name_map` 的名称与 pak 不一致；
  - `pets.json` 学习面仍引用旧 `7999xxx` / `9000xxx` 本地 id（B2 收敛目标）；
  - `--teams <path>` 传入时，检查队伍里是否还有旧 id（迁移验收用）。

用法：
    python -I tools/audit_skill_id_space.py
    python -I tools/audit_skill_id_space.py --strict-derived
    python -I tools/audit_skill_id_space.py --teams "%APPDATA%/com.loyshowdown.desktop/teams.json"
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PAK = ROOT / "assets" / "seed_data" / "skills_game_conf.json"
SEED_JSON = ROOT / "assets" / "seed_data" / "skills.json"
SEED_DB = ROOT / "assets" / "seed_data" / "seed.db"
RUST_DB = ROOT / "assets" / "seed_data" / "seed_rust.db"
DEV_DB = ROOT / ".dev_data" / "loy_showdown.sqlite"
SCORES = ROOT / "assets" / "seed_data" / "skill_scores.json"
TRAINING = ROOT / "assets" / "seed_data" / "training_reference.json"
PETS = ROOT / "assets" / "seed_data" / "pets.json"
NAME_MAP = ROOT / "core" / "battle-server" / "src" / "data" / "skill_name_map.json"
LOCAL_ID_FLOOR = 7_999_000


def load_pak() -> dict[int, dict]:
    raw = json.loads(PAK.read_text(encoding="utf-8"))["skills"]
    return {int(k): v for k, v in raw.items()}


def want_tuple(p: dict) -> tuple:
    return (
        p["name"],
        p["type"],
        p["category"],
        int(p.get("power") or 0),
        int(p["energyCost"]),
    )


def json_rows(path: Path) -> dict[int, dict]:
    data = json.loads(path.read_text(encoding="utf-8"))
    items = data["skills"] if isinstance(data, dict) else data
    out: dict[int, dict] = {}
    for s in items:
        gid = int(s.get("game_skill_id") or s.get("id") or 0)
        if gid > 0:
            out[gid] = s
    return out


def json_tuple(s: dict) -> tuple:
    pv = s.get("power")
    if isinstance(pv, dict):
        pv = pv.get("value")
    cost = s.get("cost") or {}
    return (
        s.get("name"),
        s.get("type"),
        s.get("category"),
        int(pv or 0),
        int(cost.get("base") or 0),
    )


def db_rows(path: Path, rust: bool) -> dict[int, tuple]:
    con = sqlite3.connect(str(path))
    try:
        if rust:
            rows = con.execute(
                "SELECT id, name, type, category, power, cost, power_type FROM skills"
            )
        else:
            rows = con.execute(
                "SELECT game_skill_id, name, type, category, power_value, cost_base, power_type FROM skills"
            )
        # 有效威力口径：power_type 为 NULL = 无固定威力（变化/防御/状态技）⇒ 0。
        # DB 里的 power_value 可能是动态威力的参考值（如吨位压制 160），不得直接当 pak 固定威力比较。
        return {
            int(r[0]): (
                r[1], r[2], r[3],
                int(r[4] or 0) if r[6] is not None else 0,
                int(r[5] or 0),
            )
            for r in rows
        }
    finally:
        con.close()


def compare_source(tag: str, rows: dict[int, tuple], pak: dict[int, dict]) -> list[str]:
    bad: list[str] = []
    for gid, p in pak.items():
        if gid >= LOCAL_ID_FLOOR or gid not in rows:
            continue
        have = rows[gid]
        want = want_tuple(p)
        if have != want:
            bad.append(f"{gid} {p['name']}: pak={want} ← {tag}={have}")
    return bad


def walk_skill_refs(obj, out: set[int]) -> None:
    """收集 pets.json 学习面里的 skill_id（容忍家族/形态嵌套）。"""
    if isinstance(obj, dict):
        sid = obj.get("skill_id")
        if isinstance(sid, int):
            out.add(sid)
        for v in obj.values():
            walk_skill_refs(v, out)
    elif isinstance(obj, list):
        for v in obj:
            walk_skill_refs(v, out)


def collect_training_names(obj, out: dict[int, set[str]]) -> None:
    if isinstance(obj, dict):
        if isinstance(obj.get("id"), int) and isinstance(obj.get("name"), str):
            out.setdefault(obj["id"], set()).add(obj["name"])
        for v in obj.values():
            collect_training_names(v, out)
    elif isinstance(obj, list):
        for v in obj:
            collect_training_names(v, out)


def main() -> int:
    ap = argparse.ArgumentParser(description="技能 id 空间一致性闸")
    ap.add_argument("--check", action="store_true", help="只检查（默认行为；供 run_gates 统一入口调用）")
    ap.add_argument("--strict-derived", action="store_true",
                    help="派生源（scores/training/name_map/旧 id 引用）不一致也判 FAIL")
    ap.add_argument("--teams", default="", help="可选：队伍 JSON 路径（检查旧 id 使用）")
    args = ap.parse_args()

    if not PAK.exists():
        print("[SKIP] pak skills_game_conf.json 不存在（公开仓/裁剪树）——跳过一致性闸")
        return 0

    pak = load_pak()
    failures: list[str] = []
    warnings: list[str] = []

    # ── 1) 运行期四源 ──
    sources: list[tuple[str, dict[int, tuple]]] = [
        ("skills.json", {k: json_tuple(v) for k, v in json_rows(SEED_JSON).items()}
         if SEED_JSON.exists() else {}),
        ("seed.db", db_rows(SEED_DB, rust=False) if SEED_DB.exists() else {}),
        ("seed_rust.db", db_rows(RUST_DB, rust=True) if RUST_DB.exists() else {}),
        ("dev.db", db_rows(DEV_DB, rust=False) if DEV_DB.exists() else {}),
    ]
    for tag, rows in sources:
        failures.extend(compare_source(tag, rows, pak))

    # ── 2) 派生源（名称级）──
    if SCORES.exists():
        bad = [(gid, s.get("name"), pak[gid]["name"])
               for gid, s in json_rows(SCORES).items()
               if gid < LOCAL_ID_FLOOR and gid in pak and s.get("name") != pak[gid]["name"]]
        if bad:
            msg = f"skill_scores.json 名称与 pak 不一致 {len(bad)} 条（例：{bad[:3]}）"
            (failures if args.strict_derived else warnings).append(msg)

    if TRAINING.exists():
        names: dict[int, set[str]] = {}
        collect_training_names(json.loads(TRAINING.read_text(encoding="utf-8")), names)
        bad = [(gid, sorted(ns), pak[gid]["name"]) for gid, ns in names.items()
               if gid < LOCAL_ID_FLOOR and gid in pak and pak[gid]["name"] not in ns]
        if bad:
            msg = f"training_reference.json 名称与 pak 不一致 {len(bad)} 组（例：{bad[:3]}）"
            (failures if args.strict_derived else warnings).append(msg)

    if NAME_MAP.exists():
        nm = json.loads(NAME_MAP.read_text(encoding="utf-8"))
        bad = [(int(e["id"]), e.get("name"), pak[int(e["id"])]["name"])
               for e in nm.get("entries", [])
               if e.get("kind") == "skill" and int(e["id"]) < LOCAL_ID_FLOOR
               and int(e["id"]) in pak and e.get("name") != pak[int(e["id"])]["name"]]
        if bad:
            msg = f"server name_map 名称与 pak 不一致 {len(bad)} 条（例：{bad[:3]}）"
            (failures if args.strict_derived else warnings).append(msg)

    # ── 3) 旧本地 id 引用（B2 收敛目标，默认 WARN）──
    if PETS.exists():
        refs: set[int] = set()
        walk_skill_refs(json.loads(PETS.read_text(encoding="utf-8")), refs)
        old = sorted(i for i in refs if i >= LOCAL_ID_FLOOR)
        if old:
            msg = f"pets.json 学习面仍引用旧本地 id {len(old)} 个"
            (failures if args.strict_derived else warnings).append(msg)

    if args.teams:
        tp = Path(args.teams)
        if tp.exists():
            refs: set[int] = set()
            walk_skill_refs(json.loads(tp.read_text(encoding="utf-8")), refs)
            old = sorted(i for i in refs if i >= LOCAL_ID_FLOOR)
            if old:
                msg = f"队伍文件仍使用旧本地 id：{old}"
                (failures if args.strict_derived else warnings).append(msg)

    # ── 输出 ──
    print(f"[skill-id-space] pak={len(pak)} 行；检查源：{', '.join(t for t, _ in sources)}")
    if failures:
        print(f"\n[FAIL] {len(failures)} 项：")
        for f in failures[:80]:
            print("  -", f)
    if warnings:
        print(f"\n[WARN] {len(warnings)} 项（--strict-derived 可转 FAIL）：")
        for w in warnings:
            print("  -", w)
    if not failures:
        print("\n[PASS] 运行期四源与 pak 的 name/type/category/power/cost 全一致")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
