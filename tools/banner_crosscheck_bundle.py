#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""横幅对拍 · 对齐包构建（ADR-324）——把两侧事实对齐成一次可审计的对拍输入。

它**不做判定**（判定只有一份实现：`core/battle-protocol/src/banner_crosscheck.rs`），
只负责两件事：

1. **协议侧**：从上传账本（ledger）分回合取出施放事实 `(battle, turn, side, skillId)`，
   名字来自 seed `skills` 表（`game_skill_id → name`），未收录则 `name=null`（⇒ 报告
   里落 `no_name`，不猜）。复用 `tools.protocol.opponent_counter_study.build_turns`
   （回合分段与 `et=1` 施放口径的**既有唯一实现**，L2-011）。
2. **横幅侧**：读 OCR 行清单（manifest），按 `(battle, turn, side)` 给每条施放配横幅；
   同一回合同侧多条横幅时取第一条并记 `ambiguousBanners`（歧义可见，不静默择一）。

横幅清单 schema（由采集/OCR 侧产出，本工具只读）：
```json
[{"battle": "<可选>", "turn": 3, "side": "my", "tail": "使出了會4加油！", "frame": "证据目录/xxx.png"}]
```

用法（**只写 stdout，不落盘**——用重定向决定文件）：
    python tools/banner_crosscheck_bundle.py --ledger ledger.json --banners banners.json > bundle.json
    python tools/banner_crosscheck_bundle.py --ledger ledger.json > bundle.json   # 只有协议侧

随后：
    cargo run -p battle-protocol --example banner_crosscheck -- bundle.json [--fail-on-mismatch]

合规：✅ L1-020（只出证据包，不写任何字段）/ L2-011（复用既有切分与施放口径）/ L1-019（缺名字如实 null）
"""
from __future__ import annotations

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.realpath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)

from pathlib import Path  # noqa: E402

from tools.protocol.opponent_counter_study import build_turns, load_ledger, load_skill_pool  # noqa: E402

SEED_DB = os.path.join(REPO, "assets", "seed_data", "seed.db")


def load_banners(path: str) -> list[dict]:
    with open(path, encoding="utf-8") as fp:
        doc = json.load(fp)
    rows = doc if isinstance(doc, list) else doc.get("banners") or []
    out = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        tail = (row.get("tail") or row.get("text") or "").strip()
        side = (row.get("side") or "").strip().lower()
        turn = row.get("turn")
        if not tail or side not in ("my", "enemy") or not isinstance(turn, int):
            continue
        out.append({"battle": row.get("battle"), "turn": turn, "side": side, "tail": tail, "frame": row.get("frame")})
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="banner_crosscheck_bundle")
    ap.add_argument("--ledger", required=True, help="上传账本 JSON（protocol ledger）")
    ap.add_argument("--banners", help="横幅 OCR 清单 JSON（可选；缺省则全部 no_banner）")
    ap.add_argument("--seed-db", default=SEED_DB)
    args = ap.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")

    ledger = load_ledger(Path(args.ledger))  # load_ledger 用 Path.stem 命名，必须传 Path
    turns = build_turns(ledger)
    pool = load_skill_pool(Path(args.seed_db))

    banners = load_banners(args.banners) if args.banners else []
    index: dict[tuple[str, int, str], list[int]] = {}
    for i, b in enumerate(banners):
        key = (str(b.get("battle") or ""), b["turn"], b["side"])
        index.setdefault(key, []).append(i)

    casts: list[dict] = []
    ambiguous = 0
    for rec in turns:
        battle = str(getattr(rec, "battle", "") or "")
        for side, ids in (("my", rec.my_casts), ("enemy", rec.enemy_casts)):
            for skill_id in ids:
                info = pool.get(skill_id) or {}
                # 先按 (battle,turn,side) 精确配；账本无 battle 时退化为 (turn,side)。
                hits = index.get((battle, rec.turn, side)) or index.get(("", rec.turn, side)) or []
                if len(hits) > 1:
                    ambiguous += 1
                casts.append(
                    {
                        "turn": rec.turn,
                        "side": side,
                        "skillId": int(skill_id),
                        "name": info.get("name") or None,
                        "bannerIndex": hits[0] if hits else None,
                    }
                )

    bundle = {
        "banners": [{"tail": b["tail"], "frame": b.get("frame")} for b in banners],
        "casts": casts,
        "meta": {
            "ledger": os.path.basename(args.ledger),
            "turns": len(turns),
            "casts": len(casts),
            "banners": len(banners),
            "ambiguousBanners": ambiguous,
            "skillNamesFromSeed": sum(1 for c in casts if c["name"]),
            "caliber": "证据包：只对齐事实，不做判定；判定见 Rust banner_crosscheck",
        },
    }
    print(f"回合 {len(turns)} | 施放 {len(casts)}（有名 {bundle['meta']['skillNamesFromSeed']}）"
          f" | 横幅 {len(banners)}（同键多横幅 {ambiguous}）", file=sys.stderr)
    json.dump(bundle, sys.stdout, ensure_ascii=False, indent=1)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
