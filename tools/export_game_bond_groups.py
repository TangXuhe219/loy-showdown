#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""导出「羁绊排行族系映射」（ADR-384）—— **只读脚本，JSON 打到 stdout**。

用法（在工作区根重定向到固定文件）：
    python tools/export_game_bond_groups.py --bin-conf "<数据提取目录>/BinDataCompressed" > core/battle-server/src/data/game_bond_groups.json

**权威来源 = 游戏配置**（不是我们自己的图鉴编号）：
- `PET_HANDBOOK.pvp_bond_group`：图鉴条目 → 羁绊族系 id（1..218，**与榜协议 `RankboardKey.field3` 同空间**）；
- `PETBASE_CONF`：`include_petbase_id` 里的 petbase → 名字 / `stage` / `stength_stage`；
- 展示名 = 该族系内**常驻最高阶**（排除首领化：`stage > stength_stage` 的行不参与），
  与客户端 `petCatalog.normalMaxStage` 口径一致（2026-09-03 用户口径）。

口径与已知限制：
- 只导出**有 `pvp_bond_group` 的图鉴条目**；整组缺失时服务端回落 `族系 #id`（不猜名，L1-019）；
- `pokedexNo` 取该族系代表形态的图鉴编号（前端只用于取头像，展示名以本文件为准）。

✅ 符合 L1-016（映射单源：游戏配置 → 一份 JSON → 服务端同读）、L1-019（缺失显式回落）。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import defaultdict

EXPECTED_GROUPS = 218


def load_rows(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    rows = data.get("RocoDataRows")
    if not isinstance(rows, dict):
        raise SystemExit(f"[错误] {path} 缺 RocoDataRows（先跑 bin2json.py）")
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--bin-conf",
        default=os.environ.get("ROCOM_BIN_CONF", ""),
        help="bin2json 解码目录（含 PET_HANDBOOK.json / PETBASE_CONF.json）",
    )
    args = ap.parse_args(argv)
    if not args.bin_conf:
        print("[错误] 需要 --bin-conf 或 ROCOM_BIN_CONF", file=sys.stderr)
        return 2

    handbook = load_rows(os.path.join(args.bin_conf, "PET_HANDBOOK.json"))
    petbase = load_rows(os.path.join(args.bin_conf, "PETBASE_CONF.json"))

    stage = {}
    for key, row in petbase.items():
        pid = int(row.get("id") or key)
        # 首领化形态：stage 高于常驻阶段（烈火战神 4/3、圣光迪莫 4/3）⇒ 不计入最高阶
        if (row.get("stage") or 0) > (row.get("stength_stage") or 0):
            continue
        stage[pid] = (int(row.get("stength_stage") or row.get("stage") or 0), str(row.get("name") or ""))

    groups = {}
    members = defaultdict(list)
    for row in handbook.values():
        group_id = row.get("pvp_bond_group")
        if not group_id:
            continue
        group_id = int(group_id)
        best_stage = -1
        best_name = str(row.get("name") or "")
        best_pokedex = int(row.get("id") or 0)
        for item in row.get("include_petbase_id") or []:
            for pid in item.get("petbase_id") or []:
                st, name = stage.get(int(pid), (0, str(row.get("name") or "")))
                if st > best_stage:
                    best_stage, best_name = st, name
        members[group_id].append(
            {
                "pokedexNo": int(row.get("id") or 0),
                "name": str(row.get("name") or ""),
                "stage": None if best_stage < 0 else best_stage,
            }
        )
        cur = groups.get(group_id)
        cand = {"displayName": best_name, "pokedexNo": best_pokedex, "stage": best_stage}
        # 展示名取「阶段最高」；同阶段按图鉴编号小的优先（稳定可复现）
        if (
            cur is None
            or cand["stage"] > cur["stage"]
            or (cand["stage"] == cur["stage"] and cand["pokedexNo"] < cur["pokedexNo"])
        ):
            groups[group_id] = cand

    out_groups = {}
    for gid in sorted(groups):
        cur = groups[gid]
        out_groups[str(gid)] = {
            "displayName": cur["displayName"],
            "pokedexNo": cur["pokedexNo"],
            "evolutionStage": cur["stage"],
            "members": sorted(members[gid], key=lambda m: m["pokedexNo"]),
        }

    payload = {
        "schema": "game_bond_groups/v1",
        "source": "PET_HANDBOOK.pvp_bond_group + PETBASE_CONF (S5c pak, bin2json)",
        "grain": "族系 = 游戏羁绊分组（pvp_bond_group），展示名 = 组内常驻最高阶（排除首领化）",
        "groupCount": len(out_groups),
        "groups": out_groups,
    }
    # 显式写 UTF-8 字节：中文 Windows 下 stdout 默认按 GBK 编码（实测重定向会把 JSON 写坏）
    text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"
    sys.stdout.buffer.write(text.encode("utf-8"))
    sys.stdout.buffer.flush()

    print("族系组数：%d（期望 %d）" % (len(out_groups), EXPECTED_GROUPS), file=sys.stderr)
    for gid in ("3", "20", "141", "194", "217", "218"):
        g = out_groups.get(gid)
        print(
            "  #%s: %s pokedex=%s members=%s"
            % (
                gid,
                g["displayName"] if g else "—",
                g["pokedexNo"] if g else "—",
                [m["name"] for m in g["members"]] if g else [],
            ),
            file=sys.stderr,
        )
    return 0 if len(out_groups) == EXPECTED_GROUPS else 1


if __name__ == "__main__":
    raise SystemExit(main())
