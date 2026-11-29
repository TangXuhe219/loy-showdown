#!/usr/bin/env python3
"""ADR-345 · 面板真值回放 fixture 裁剪器：从本机全量 tick 流生成可入库样本。

入库纪律（与 `_tmp_corpus/` 不入库相对）：tick 流是**解析后事实**（无密钥/令牌 raw），
但仍按体积最小化裁剪——
- 保留头 `--head` 个 tick（0x3bc/0x1316 名单期）+ 尾 `--tail` 个（终局状态，断言读端态）；
- `facts.castEvents / deaths` 置空（断言只消费 enterLineup/rosters/turns，不减损覆盖）；
- `facts.turns` 保留（号位序断言取最后一帧带池回合）。

用法：
```
python tools/truth/trim_panel_fixture.py <tick.jsonl> <out.jsonl> [--head 6] [--tail 4]
```
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description="面板真值回放 fixture 裁剪器")
    parser.add_argument("src", type=Path)
    parser.add_argument("dst", type=Path)
    parser.add_argument("--head", type=int, default=6)
    parser.add_argument("--tail", type=int, default=4)
    args = parser.parse_args()

    lines = [json.loads(l) for l in args.src.read_text(encoding="utf-8").splitlines() if l.strip()]
    game = lines[0]
    ticks = [l for l in lines[1:] if l.get("type") == "tick"]
    if not ticks:
        raise SystemExit("无 tick 行（非 tick 流文件？）")

    facts = dict(game.get("facts") or {})
    facts["castEvents"] = []
    facts["deaths"] = []
    game["facts"] = facts
    game["fixtureTrimmed"] = {"sourceTicks": len(ticks), "head": args.head, "tail": args.tail}

    keep = ticks[: args.head] + (ticks[-args.tail:] if args.tail and len(ticks) > args.head + args.tail else [])
    args.dst.parent.mkdir(parents=True, exist_ok=True)
    with args.dst.open("w", encoding="utf-8") as f:
        f.write(json.dumps(game, ensure_ascii=False) + "\n")
        for t in keep:
            f.write(json.dumps(t, ensure_ascii=False) + "\n")
    print(f"{args.dst.name}: ticks {len(ticks)} → {len(keep)}，size {args.src.stat().st_size} → {args.dst.stat().st_size}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
