#!/usr/bin/env python3
"""效果增量表（ADR-434 第 1 层 · 固定效果层类）。

## 这是什么

对每次施放，从 `effects_during_cast` 算每种效果在目标身上的**增量**：
`delta = stacks(after) - stacks(before)`（协议 `stacks` 是更新后的值，`change=1/2` 都是
「设为」，所以增量必须减去施放前层数——s088 T38 暴风雪 8→9 的实证）。

按 `(skill, effect)` 聚合增量分布，输出「引擎写死值 vs 协议增量」的对照候选。
**只统计有 effect 行的样本**；0 行多半是采集缺口，不计分母。

## 用法

```
python -I tools/proofs/effect_delta_table.py            # 打印聚合表
python -I tools/proofs/effect_delta_table.py --skill 连续毒针
```
"""

from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CASTS = ROOT / "docs" / "proofs" / "observations" / "casts.jsonl"
NAMES = ROOT / "core" / "protocol-wire" / "src" / "effect_names_generated.rs"


def load_names() -> dict[int, str]:
    import re

    names: dict[int, str] = {}
    for line in NAMES.read_text(encoding="utf-8").splitlines():
        match = re.match(r'\s*\((2\d{7}), "(.*)"\),\s*$', line)
        if match:
            names[int(match.group(1))] = match.group(2)
    return names


def main() -> int:
    parser = argparse.ArgumentParser(description="效果增量表")
    parser.add_argument("--skill", default=None, help="只看这个技能（名字或 id）")
    parser.add_argument("--min-support", type=int, default=1)
    args = parser.parse_args()

    names = load_names()
    casts = [json.loads(line) for line in CASTS.read_text(encoding="utf-8").splitlines() if line.strip()]

    agg: dict[tuple, Counter] = defaultdict(Counter)
    detail: dict[tuple, list] = defaultdict(list)
    for cast in casts:
        if args.skill and args.skill not in (cast["skill_name"], str(cast["skill"])):
            continue
        for target in cast["targets"]:
            tgt = str(target["target"])
            before = (target["status_at_first_hit"] or {}).get(tgt, {})
            # 同一效果可能多条更新行；取最后一条的 stacks 作为 after。
            after: dict[int, int] = {}
            for row in cast["effects_during_cast"]:
                if row["effect"] is None or row["change"] not in (1, 2) or row["stacks"] is None:
                    continue
                if str(row["target"]) != tgt:
                    continue
                after[row["effect"]] = row["stacks"]
            for effect, stacks in after.items():
                key = (cast["skill"], cast["skill_name"], effect, names.get(effect, "?"))
                before_v = before.get(f"{effect}:{names.get(effect, '?')}", 0)
                agg[key][stacks - before_v] += 1
                detail[key].append((cast["session"], cast["turn"], target["hit_count"], before_v, stacks))

    rows = sorted(agg.items(), key=lambda kv: (-sum(kv[1].values()), kv[0][0] or 0))
    shown = 0
    for (skill, skill_name, effect, effect_name), counter in rows:
        total = sum(counter.values())
        if total < args.min_support:
            continue
        fixed = len(counter) == 1
        flag = "FIXED" if fixed else "VARIES"
        print(f"{flag:6} {skill_name or skill:>8} × {effect_name}({effect})  增量分布={dict(sorted(counter.items()))}  n={total}")
        if not fixed:
            for item in detail[(skill, skill_name, effect, effect_name)][:6]:
                print(f"         {item[0]} T{item[1]} hits={item[2]} {item[3]}→{item[4]}")
        shown += 1
    print(f"-- {shown} 条 (skill×effect)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
