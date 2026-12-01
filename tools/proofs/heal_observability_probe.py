#!/usr/bin/env python3
"""治疗/吸血可观测性探针（ADR-434 · 记录「判不了」的边界）。

## 结论（2026-12-01 实测，别再重复探索）

协议**没有治疗/护盾/固定回复的独立行**（`battle_events` 只有
cast / effect / damage / switch / death / resonance / weather 七类）。HP 只能从
回合末状态（`battle_turns.turns[].hpState`）读到**净变化** = 治疗 − 受伤。

因此反推治疗量需要「该回合该宠**未受伤**」这个前提：

- 全语料 HP 回升 **173 次**；
- 其中回合末带吸血标记（`20540010`）的只有 **2 次**，且这两次都不满足
  「回复 = 造成伤害 × 10% × 层数」（一次该回合没出手、一次净回复只有期望的一半）。

⇒ **治疗/吸血子域在现有语料下不可判**。要么等协议补治疗行，要么等「零受伤」样本够厚。
本工具把这两个数字打出来，防止下一轮再从零开始探。

## 用法

```
python -I tools/proofs/heal_observability_probe.py
python -I tools/proofs/heal_observability_probe.py --detail
```
"""

from __future__ import annotations

import argparse
import collections
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TURNS = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_turns.jsonl"
EVENTS = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_events.jsonl"
ROSTER = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_roster.jsonl"
LIFESTEAL = 20540010


def main() -> int:
    parser = argparse.ArgumentParser(description="治疗/吸血可观测性探针")
    parser.add_argument("--detail", action="store_true")
    args = parser.parse_args()

    hp_by_turn: dict[str, dict[tuple, int]] = collections.defaultdict(dict)
    for line in TURNS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for turn in row.get("turns") or []:
            for item in turn.get("hpState") or []:
                if isinstance(item, dict) and "hp" in item:
                    side, slot = item.get("side"), item.get("slot")
                    if side is not None and slot is not None:
                        hp_by_turn[row["session"]][(turn["turn"], side, slot)] = item["hp"]

    taken: dict[tuple, int] = collections.defaultdict(int)
    dealt: dict[tuple, int] = collections.defaultdict(int)
    lifesteal: dict[tuple, int] = collections.defaultdict(int)
    for line in EVENTS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        key = (event["session"], event.get("turn") or 0)
        if event.get("kind") == "damage" and event.get("damage"):
            if event.get("target") is not None:
                taken[(key[0], key[1], event["target"])] += event["damage"]
            if event.get("actor") is not None:
                dealt[(key[0], key[1], event["actor"])] += event["damage"]
        elif event.get("kind") == "effect" and event.get("effect") == LIFESTEAL and event.get("stacks") is not None:
            lifesteal[(key[0], key[1], event.get("target"))] = event["stacks"]

    slot_cluster: dict[str, dict[tuple, int]] = collections.defaultdict(dict)
    for line in ROSTER.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for side_idx, side in enumerate(row.get("sides") or []):
            for slot_idx, slot in enumerate(side.get("slots") or []):
                cluster = slot.get("cluster")
                if cluster is not None:
                    slot_cluster[row["session"]][(side_idx, slot_idx)] = cluster

    rises = 0
    with_lifesteal = 0
    fits = 0
    details = []
    for session, by_turn in hp_by_turn.items():
        turns = sorted({k[0] for k in by_turn})
        for index in range(1, len(turns)):
            turn, prev_turn = turns[index], turns[index - 1]
            for (t, side, slot), hp in list(by_turn.items()):
                if t != turn:
                    continue
                prev = by_turn.get((prev_turn, side, slot))
                if prev is None or hp is None:
                    continue
                delta = hp - prev
                if delta <= 0:
                    continue
                rises += 1
                cluster = slot_cluster[session].get((side, slot))
                stacks = lifesteal[(session, turn, cluster)] if cluster is not None else 0
                if not stacks:
                    continue
                with_lifesteal += 1
                dealt_damage = dealt[(session, turn, cluster)] if cluster is not None else 0
                took = taken[(session, turn, cluster)] if cluster is not None else 0
                expect = int(dealt_damage * 0.1 * stacks)
                if delta == expect:
                    fits += 1
                details.append((session, turn, side, slot, stacks, dealt_damage, took, prev, hp, delta, expect))

    print("治疗/吸血可观测性（ADR-434）")
    print(f"  HP 回升次数：{rises}")
    print(f"  其中回合带吸血标记：{with_lifesteal}")
    print(f"  满足「净回复 = 造成伤害×10%×层数」：{fits}")
    print("  结论：协议无治疗独立行，HP 只有净差 ⇒ 治疗子域在现有语料下**不可判**（需治疗行或零受伤样本）")
    if args.detail:
        for d in details:
            print(f"  {d[0]} T{d[1]} side{d[2]}c{d[3]} 层={d[4]} 打出={d[5]} 承受={d[6]} HP {d[7]}→{d[8]} 净+{d[9]} 期望={d[10]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
