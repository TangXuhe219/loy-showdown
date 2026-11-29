#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把「精灵实际能学、但种子库缺失」的技能按 pak 真值补进 seed（**只新增，不改旧行**）。

为什么存在
----------
S5 之前 seed `skills` 有两条缺口，性质不同：
  ① 展示名缺失 —— 服务端统计侧已由 `tools/export_server_skill_map.py` 解决（skill_name_map.json）；
  ② **行缺失** —— 图鉴 / 队伍编辑 / 伤害计算器 / FFI 快照走 seed `skills`，缺行就只能显示 id。
本工具只补 ②，且只 INSERT 缺失 id：既有行的数值/描述纠偏仍走 `import_bindata_to_db.py`
的「dry-run 差异报告 + confirm_checklist 人工确认」流程，不在本工具职责内（避免变成第二条覆写路径）。

数据源（全部 pak 真值，无二手口径）
----------------------------------
  <bin>/SKILL_CONF.json        技能本体（名字/描述/能耗/威力/属性/分类）
  <bin>/LEVEL_SKILL_CONF.json  精灵升级学到的技能 ⇒ 决定「哪些技能算必须补」
  <bin>/SEASON_PETBASE.json    精灵所属赛季 ⇒ 技能的 season 取其「学会它的精灵里最小赛季」

字段映射**复用** `import_bindata_to_db.load_bindata_skills`（映射表单一实现，禁止复制一份）。

不映射 / 不猜的字段（L1-019）
---------------------------
  - `priority`：pak `skill_priority` 恒为 5，而 seed 语义是 -1/0/1（604/613 行是 0）。
    两者不是同一编码，**不映射**，新行一律落 0（不改变出手顺序的相对关系），并在此登记；
  - `max_hits`：pak 无结构化连击字段（「2连击」只写在描述文本里），落 0 并列 TODO，
    待引擎/图鉴批次按官方文本或实测收敛；
  - `skill_uid`：既有 uid 无法用 id/name 的 md5 复现（来源不同），新行用
    确定性 `md5("skill:<id>")[:16]` 生成，保证稳定 + 唯一，并在 notes 标记来源。

用法
----
    python tools/add_missing_skills_from_pak.py --dry-run
    python tools/add_missing_skills_from_pak.py --execute
    python tools/add_missing_skills_from_pak.py --check     # 缺口不为 0 即退出码 1（闸）

合规：✅ L1-016（映射单源复用）/ L1-019（未定字段显式登记不猜）/ L1-018（数值来自 pak 真值）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REPO = SCRIPT_DIR.parent
sys.path.insert(0, str(SCRIPT_DIR))

from import_bindata_to_db import load_bindata_skills, load_bindata_table  # noqa: E402

SEED = REPO / "assets/seed_data/seed_rust.db"
BACKUP_DIR = SCRIPT_DIR / "backups"
DEFAULT_BIN = Path("D:/pak_unpack_test/parsed_s5c/NRC/Content/ScriptC/Data/Bin/BinDataCompressed")


def skill_uid_for(skill_id: int) -> str:
    """确定性 uid（我们自己的命名空间；既有 uid 无法复现，见模块 docstring）。

    用 SHA-256 截前 16 位十六进制（与既有 uid 同宽度）：这里只做稳定标识，不承担任何
    密码学保证，但也没必要用弱哈希。
    """
    return hashlib.sha256(f"skill:{skill_id}".encode("utf-8")).hexdigest()[:16]


def load_pet_skill_refs(bin_dir: Path) -> dict[int, set[int]]:
    """精灵 → 它能学到的技能 id 集合（LEVEL_SKILL_CONF）。"""
    rows = load_bindata_table(bin_dir, "LEVEL_SKILL_CONF.json")
    refs: dict[int, set[int]] = {}
    for pid, row in rows.items():
        try:
            pet_id = int(pid)
        except (TypeError, ValueError):
            continue
        ids = set()
        for lv in row.get("level", []) or []:
            param = lv.get("param")
            if isinstance(param, int):
                ids.add(param)
        refs[pet_id] = ids
    return refs


def load_pet_season(bin_dir: Path) -> dict[int, int]:
    path = bin_dir / "SEASON_PETBASE.json"
    if not path.exists():
        return {}
    rows = json.loads(path.read_text(encoding="utf-8")).get("RocoDataRows", {})
    out = {}
    for pid, row in rows.items():
        try:
            season = row.get("season")
            if isinstance(season, int):
                out[int(pid)] = season
        except (TypeError, ValueError):
            continue
    return out


def build_plan(bin_dir: Path, conn: sqlite3.Connection):
    mapped, unmapped_types = load_bindata_skills(bin_dir)
    refs = load_pet_skill_refs(bin_dir)
    pet_season = load_pet_season(bin_dir)

    # 只认「我们图鉴里有的精灵」：LEVEL_SKILL_CONF 里混着 BOSS/怪物/测试精灵（9004/9815/200002 等）
    # 与特殊形态（3627~3629，energy_rule=42、energy_cost 按千分比记 1000/800），它们的技能不是
    # 玩家能学的，补进来只会污染图鉴/计算器。名册口径 = seed `pet_forms.game_pet_id`。
    roster = {r[0] for r in conn.execute(
        "select game_pet_id from pet_forms where game_pet_id is not null"
    )}
    excluded = sorted(pid for pid in refs if pid not in roster)
    refs = {pid: ids for pid, ids in refs.items() if pid in roster}
    if excluded:
        print(f"[scope] 非名册精灵 {len(excluded)} 个已排除（BOSS/怪物/特殊形态）：{excluded[:8]}"
              f"{'…' if len(excluded) > 8 else ''}")

    needed: dict[int, set[int]] = {}
    for pid, ids in refs.items():
        for sid in ids:
            needed.setdefault(sid, set()).add(pid)

    have = {r[0] for r in conn.execute("select id from skills")}
    missing = sorted(sid for sid in needed if sid not in have)

    # 学会它的精灵里最小赛季（无赛季记录 ⇒ 空串，不猜）
    def season_for(sid: int) -> str:
        seasons = [pet_season[p] for p in needed[sid] if p in pet_season]
        return f"S{min(seasons)}" if seasons else ""

    plan = []
    for sid in missing:
        row = mapped.get(sid)
        if row is None:
            print(f"  [warn] SKILL_CONF 缺行，无法补：{sid}")
            continue
        plan.append(
            {
                "id": sid,
                "name": row["name"],
                "power": row["powerValue"] or 0,
                "type": row["type"] or "normal",  # 无属性（dam_type 1/7/21）与既有行同口径落 normal
                "category": row["category"],
                "priority": 0,  # pak skill_priority 恒 5，编码不同 ⇒ 不映射（见 docstring）
                "cost": row["costBase"],
                "max_hits": 0,  # pak 无结构化连击字段（TODO）
                "description": row["description"],
                "skill_uid": skill_uid_for(sid),
                "usage": row["usage"],
                "season": season_for(sid),
                "learned_by": sorted(needed[sid]),
            }
        )
    return plan, mapped, have, unmapped_types


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", type=Path, default=DEFAULT_BIN, help="数据提取产物 BinDataCompressed 目录")
    ap.add_argument("--db", type=Path, default=SEED)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--execute", action="store_true")
    ap.add_argument("--check", action="store_true", help="缺口必须为 0，否则退出码 1")
    args = ap.parse_args()

    conn = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    plan, mapped, have, unmapped_types = build_plan(args.bin, conn)
    conn.close()

    if unmapped_types:
        print(f"[warn] 出现未映射的属性编号 skill_dam_type={sorted(unmapped_types)}（按 normal 落）")
    print(f"pak 技能 {len(mapped)} 条；seed 现有 {len(have)} 条；精灵可学但 seed 缺失 {len(plan)} 条")
    for p in plan:
        print(f"  +{p['id']} {p['name']}（{p['type']}/{p['category']}/{p['usage']} 费用{p['cost']} 威力{p['power']} "
              f"season={p['season'] or '?'} 学会者{p['learned_by'][:3]}{'…' if len(p['learned_by']) > 3 else ''}）")

    if args.check:
        if plan:
            print(f"[check] 仍有 {len(plan)} 条缺口，请重跑 --execute")
            return 1
        print("[check] OK：精灵可学技能在 seed 中无缺口")
        return 0

    if not args.execute or args.dry_run:
        print("[dry-run] 未写入（加 --execute 落库）")
        return 0
    if not plan:
        print("[execute] 无缺口，跳过")
        return 0

    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    backup = BACKUP_DIR / f"{args.db.name}.{time.strftime('%Y%m%d_%H%M%S')}.bak"
    shutil.copy2(args.db, backup)
    print(f"[backup] {backup}")

    payload = [
        (p["id"], p["name"], p["power"], p["type"], p["category"], p["priority"], p["cost"],
         p["max_hits"], p["description"], p["skill_uid"], p["usage"], p["season"],
         f"新增于 2026-11-10（pak 真值；uid 由 skill:<id> 派生，见 tools/add_missing_skills_from_pak.py）")
        for p in plan
    ]
    conn = sqlite3.connect(args.db)
    with conn:
        conn.executemany(
            "insert into skills (id,name,power,type,category,priority,cost,max_hits,description,"
            "skill_uid,usage,season,notes) values (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            payload,
        )
    total = conn.execute("select count(*) from skills").fetchone()[0]
    uid_dup = conn.execute(
        "select skill_uid,count(*) c from skills group by 1 having c>1"
    ).fetchall()
    conn.close()
    print(f"[execute] 写入 {len(payload)} 条，skills 共 {total} 条；uid 重复 {uid_dup or '无'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
