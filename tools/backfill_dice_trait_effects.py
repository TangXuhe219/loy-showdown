#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""骰子特性「游戏的本质」结构化效果行回填（ADR-303 · 2026-11-07）。

来源与口径（CORR-BATTLE-059 / DBT-DATA-072）：
- 一阶（滴溜豚，trait_uid=97e386d9f2183862，traits.id=300083）：1~6 点效果 =
  武松松视频六点图（2026-11-07 用户转交，图 1 原文）——全部「场上所有精灵」；
- 二阶（滴廿豚，trait_uid=derived_youxidebenzhi_diniantun，traits.id=300083001）：
  1~20 点效果 = 薄海纸鱼社区实测表（图 2 原文）——**本脚本不写**；
  该表随 ADR-262 派生拆分行落 `tools/migrate_trait_identity.py`（仅在
  seed_rust.db 生效，与拆分同证据链、同批次幂等），见 SPLITS 效果行扩展。
- 数值为社区实测二手口径，官方点数对照表未公布；收敛路径 = pak 数据提取 /
  协议帧 / 官方公告（数据债台账 DBT-DATA-072）。文本剔除社区测试者署名
  （「Tomcatters测」等），溯源信息保留在 DBT 条目。

幂等性：按 (trait_uid, effect_index) 先删后插，可重复执行。
写库前自动备份 dev 库。
"""
from __future__ import annotations

import argparse
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEV_DB = ROOT / ".dev_data" / "loy_showdown.sqlite"

STAGE1_UID = "97e386d9f2183862"  # traits.id=300083（一阶 1~6，滴溜豚）

# 一阶六点（图 1 原文）：label「N点」，text 为效果正文。
STAGE1_ROWS: list[tuple[int, str, str, list[str]]] = [
    (1, "1点", "回合结束场上所有精灵回复10%生命", ["buff"]),
    (2, "2点", "场上所有精灵物攻+50%", ["buff"]),
    (3, "3点", "场上所有精灵魔攻+50%", ["buff"]),
    (4, "4点", "场上所有精灵物防-80%", ["other"]),
    (5, "5点", "场上所有精灵魔防-80%", ["other"]),
    (6, "6点", "场上所有精灵速度+50", ["buff"]),
]


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="骰子特性一阶效果行回填（dev 库）")
    ap.add_argument("--db", default=str(DEV_DB), help="目标库路径（默认 dev 库）")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    db_path = Path(args.db)
    if not db_path.exists():
        print(f"[fail] 数据库不存在：{db_path}")
        return 1

    if not args.dry_run:
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        bak = db_path.with_suffix(db_path.suffix + f".bak_dice_{stamp}")
        shutil.copy2(db_path, bak)
        print(f"[ok] 已备份 → {bak.name}")

    con = sqlite3.connect(db_path)
    cur = con.cursor()

    # 特性行存在性校验（uid 必须已在 traits 表，trait_effects 有 FK 约束）
    row = cur.execute(
        "SELECT trait_id, trait_name, description FROM traits WHERE trait_uid = ?",
        (STAGE1_UID,),
    ).fetchone()
    if row is None:
        print(f"[fail] traits 表无 uid={STAGE1_UID} 行，禁止插入孤儿效果行（FK 口径）")
        con.close()
        return 1
    trait_id, trait_name, desc = row
    print(f"[ok] 特性行：id={trait_id} name={trait_name} desc={desc[:40]}")

    if args.dry_run:
        exist = cur.execute(
            "SELECT count(*) FROM trait_effects WHERE trait_uid = ?", (STAGE1_UID,)
        ).fetchone()[0]
        print(f"[dry-run] 将标记 is_effect_container=1 并重建 {len(STAGE1_ROWS)} 行（现存量 {exist}）")
        con.close()
        return 0

    # 容器特性标记（trait_effects 解析与 UI 展示的门控列）
    cur.execute(
        "UPDATE traits SET is_effect_container = 1 WHERE trait_uid = ?", (STAGE1_UID,)
    )
    # 幂等重建
    cur.execute("DELETE FROM trait_effects WHERE trait_uid = ?", (STAGE1_UID,))
    for idx, label, text, types in STAGE1_ROWS:
        cur.execute(
            "INSERT INTO trait_effects (trait_uid, effect_index, effect_label, effect_text, effect_types)"
            " VALUES (?, ?, ?, ?, ?)",
            (STAGE1_UID, idx, label, text, str(types).replace("'", '"')),
        )
    con.commit()

    n = cur.execute(
        "SELECT count(*) FROM trait_effects WHERE trait_uid = ?", (STAGE1_UID,)
    ).fetchone()[0]
    flag = cur.execute(
        "SELECT is_effect_container FROM traits WHERE trait_uid = ?", (STAGE1_UID,)
    ).fetchone()[0]
    print(f"[ok] 一阶效果行 {n}/6 已写入；is_effect_container={flag}")
    con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
