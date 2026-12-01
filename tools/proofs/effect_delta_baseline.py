#!/usr/bin/env python3
"""效果增量基线（ADR-434 · 固定效果层类，纯协议）。

## 这是什么

对每次施放、每个**单次更新**的 (技能 × 效果) 组合，算目标身上的增量
`stacks_after − stacks_before`（协议 `change=1/2` 都是「设为」，增量必须减施放前层数）。
把语料里**恒定**的增量固化成基线；`check_candidates.py` 拿它做回归断言——
新语料里同一技能同一效果的增量一变就报警。

## 口径（重要）

- 只收**单次更新**：同一 (施放, 效果, 目标) 出现多行的是「逐段累加」族（中毒每段 +1 等），
  归 C10 类断言，不进增量基线（否则把段数差异当成增量违法）。
- `stacks_before` 取施放前的整份状态快照（`status_before_cast[target]`），不取伤害命中时
  快照——后者已被本次施放污染。
- 只收 `n >= --min-support` 且**增量唯一**的组合；多变体是「条件/层层叠加」族，本基线不判。
- 目标身上带**未命名效果**（效果名表无此 id）的样本跳过：未建模的转化/护盾会污染增量。

## 用法

```
python -I tools/proofs/effect_delta_baseline.py              # 重生成基线
python -I tools/proofs/effect_delta_baseline.py --check      # 只校验是否过期
```
"""

from __future__ import annotations

import argparse
import collections
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CASTS = ROOT / "docs" / "proofs" / "observations" / "casts.jsonl"
SKILLS = ROOT / "assets" / "seed_data" / "skills.json"
NAMES = ROOT / "core" / "protocol-wire" / "src" / "effect_names_generated.rs"
OUT = ROOT / "docs" / "proofs" / "observations" / "effect_delta_baseline.json"
SCHEMA = "effect_delta_baseline/v1"


def load_effect_names() -> dict[int, str]:
    names: dict[int, str] = {}
    for line in NAMES.read_text(encoding="utf-8").splitlines():
        match = re.match(r'\s*\((2\d{7}), "(.*)"\),\s*$', line)
        if match:
            names[int(match.group(1))] = match.group(2)
    return names


def main() -> int:
    parser = argparse.ArgumentParser(description="效果增量基线")
    parser.add_argument("--min-support", type=int, default=3)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--out", default=str(OUT))
    args = parser.parse_args()

    names = load_effect_names()
    skills = {s["id"]: s for s in json.loads(SKILLS.read_text(encoding="utf-8")).get("skills") or []}
    casts = [json.loads(line) for line in CASTS.read_text(encoding="utf-8").splitlines() if line.strip()]

    deltas: dict[tuple[int, int], collections.Counter] = collections.defaultdict(collections.Counter)
    skipped_multi = skipped_unknown = 0
    for cast in casts:
        before_all = cast.get("status_before_cast") or {}
        grouped: dict[tuple[int, int], list[dict]] = collections.defaultdict(list)
        for row in cast.get("effects_during_cast") or []:
            if row.get("effect") is None or row.get("change") not in (1, 2) or row.get("stacks") is None:
                continue
            if row.get("target") is None:
                continue
            grouped[(row["effect"], int(row["target"]))].append(row)
        for (effect, target), rows in grouped.items():
            if len(rows) > 1:
                skipped_multi += 1
                continue
            target_before = before_all.get(str(target)) or {}
            unknown = [k for k in target_before if int(k.split(":")[0]) not in names]
            if unknown:
                skipped_unknown += 1
                continue
            before = next((v for k, v in target_before.items() if int(k.split(":")[0]) == effect), 0)
            deltas[(cast["skill"], effect)][rows[0]["stacks"] - before] += 1

    entries = []
    for (skill_id, effect), counter in sorted(deltas.items()):
        total = sum(counter.values())
        if total < args.min_support or len(counter) != 1:
            continue
        # 技能必须已知（`skills.json` 有名字）：`skill=None` 的行是表外 id / 特性触发行，
        # 多个不同来源被并到同一键，不是「同一技能的恒定增量」，不能当不变量。
        skill_name = (skills.get(skill_id) or {}).get("name")
        if not skill_name:
            continue
        (delta, count), = counter.items()
        entries.append(
            {
                "skill": skill_id,
                "skillName": skill_name,
                "effect": effect,
                "effectName": names.get(effect),
                "delta": delta,
                "n": count,
            }
        )

    payload = {
        "schema": SCHEMA,
        "corpus": "docs/collab/damage_dataset_20261130 + docs/proofs/observations/casts.jsonl",
        "rule": "只收单次更新、目标无未命名效果、n>=%d 且增量唯一的 (技能,效果) 组合" % args.min_support,
        "entries": entries,
        "note": "由 effect_delta_baseline.py 重生成；check_candidates.py 读它做 effect_delta_const 断言。",
    }
    if args.check:
        existing = Path(args.out)
        if not existing.is_file():
            print(f"缺 {existing}", file=sys.stderr)
            return 1
        if json.loads(existing.read_text(encoding="utf-8")) != payload:
            print(f"{existing} 过期（重跑本工具）", file=sys.stderr)
            return 1
        print(f"{existing} 最新（{len(entries)} 条恒定增量，跳过多重更新 {skipped_multi} / 未命名效果 {skipped_unknown}）")
        return 0

    Path(args.out).write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(
        f"写出 {Path(args.out).name}: {len(entries)} 条恒定增量"
        f"（跳过多重更新 {skipped_multi} / 未命名效果 {skipped_unknown}）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
