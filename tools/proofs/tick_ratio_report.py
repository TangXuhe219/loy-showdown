#!/usr/bin/env python3
"""持续伤害（DOT）tick 校验：毒 3% / 灼烧 2%，都乘属性克制（ADR-434）。

## 规则（用户 2026-12-01 口径 + 语料实证）

**中毒减益、中毒印记、灼烧的 tick 都是属性伤害**（毒 / 火），所以不是固定百分比：

```
毒   tick = floor(maxHP × 3% × 毒层数) × 克制(毒 → 该精灵属性)
灼烧 tick = floor(maxHP × 2% × 燃层数) × 克制(火 → 该精灵属性)
```

实测：**178/181 tick 行命中（98.3%）**；3 条残差 = 2 条 ±1 取整 + 1 条层数口径。

## 为什么之前对不上（重要）

引擎侧一直是对的（`turn_end_phase_resolver` 的毒/灼烧 tick 都走 `type_resolver`）——
偏差来自**回放探针把所有精灵属性填成 `normal`**（契约 v1 不带属性）。现已按种子库形态表
（confId → `pets.json` 的 `game_base_conf_id`）注入到 `PetSeed.types`。

## 三个混淆项（不排除就会得到假结论）

1. **毒印 tick 与毒 tick 是同一个 `skill=200700` 伤害行**——不排除队伍级印记，系数会被看成
   2 倍（排除后 2 倍族由 33 降到 4）；
2. **灼烧也走 `skill=200700`**，且层数逐回合减半（10→5→2→1）——必须按「该回合实际层数」算；
3. 层数取 **tick 行之前**的最后一条效果行（回合内先后顺序：施放回写的层数可能是 tick 之后）。

## 用法

```
python -I tools/proofs/tick_ratio_report.py            # 命中率 + 残差
python -I tools/proofs/tick_ratio_report.py --detail   # 每样本明细
python -I tools/proofs/tick_ratio_report.py --check    # 残差超阈值即退出 1（闸）
```
"""

from __future__ import annotations

import argparse
import collections
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EVENTS = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_events.jsonl"
ROSTER = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_roster.jsonl"
FORM_TRAITS = ROOT / "assets" / "seed_data" / "form_traits.json"
PETS = ROOT / "assets" / "seed_data" / "pets.json"
TYPE_CHART = ROOT / "assets" / "seed_data" / "type_chart.json"

POISON, MARK, BURN = 20070010, 20070011, 20070020
TICK_SKILL = 200700
# key → (效果 id, tick 伤害属性, 基数占 maxHP 比例)
DOT_BASE = {"poison": (POISON, "poison", 0.03), "burn": (BURN, "fire", 0.02)}
MAX_RESIDUAL = 4  # --check 闸：残差超过这个数即失败

PET_NAMES: dict[int, str] = {}


def load_pets() -> dict[int, list[str]]:
    """confId → 形态属性（`game_base_conf_id` 锚；属性是静态游戏数据）。"""
    out: dict[int, list[str]] = {}
    data = json.loads(PETS.read_text(encoding="utf-8"))
    for pet in data.get("pets") or data:
        for form in pet.get("forms") or []:
            conf = form.get("game_base_conf_id")
            if conf is None:
                continue
            types = [t for t in (form.get("primary_type"), form.get("secondary_type")) if t]
            if types:
                out[conf] = types
            if form.get("pet_name"):
                PET_NAMES[conf] = form["pet_name"]
    return out


def type_multiplier(chart: dict, attack: str, defenders: list[str]) -> float:
    """克制加法 / 抵抗乘法（与 boundary_common::parse::type_multiplier 同口径）。"""
    weak = resist = 0
    for dtype in defenders:
        value = chart.get(attack, {}).get(dtype, 1.0)
        if value == 2.0:
            weak += 1
        elif value == 0.5:
            resist += 1
    return (1.0 + weak) * (0.5 ** resist)


def main() -> int:
    parser = argparse.ArgumentParser(description="DOT tick 校验（毒/灼烧 × 属性克制）")
    parser.add_argument("--detail", action="store_true")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    form_types = load_pets()
    chart = json.loads(TYPE_CHART.read_text(encoding="utf-8"))["chart"]
    ft = json.loads(FORM_TRAITS.read_text(encoding="utf-8"))
    trait_rows = ft.get("forms") or ft
    trait_rows = trait_rows if isinstance(trait_rows, list) else list(trait_rows.values())
    conf_trait = {r["confId"]: r.get("traitName") for r in trait_rows if r.get("confId")}

    hp_max: dict[str, dict[int, int]] = collections.defaultdict(dict)
    side_of: dict[str, dict[int, int]] = collections.defaultdict(dict)
    conf_of: dict[str, dict[int, int]] = collections.defaultdict(dict)
    for line in ROSTER.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for side_idx, side in enumerate(row.get("sides") or []):
            for slot in side.get("slots") or []:
                cluster = slot.get("cluster")
                if cluster is None:
                    continue
                side_of[row["session"]][cluster] = side_idx
                conf_of[row["session"]][cluster] = slot.get("confId")
                if slot.get("hpMax"):
                    hp_max[row["session"]][cluster] = slot["hpMax"]

    by_turn: dict[tuple, list] = collections.defaultdict(list)
    for idx, line in enumerate(EVENTS.read_text(encoding="utf-8").splitlines()):
        if not line.strip():
            continue
        event = json.loads(line)
        event["_i"] = idx
        by_turn[(event["session"], event.get("turn") or 0)].append(event)

    carry: dict[str, dict[tuple, int]] = {key: collections.defaultdict(int) for key in DOT_BASE}
    team_mark: dict[tuple, int] = collections.defaultdict(int)
    samples: list[dict] = []
    for (session, turn), evs in sorted(by_turn.items()):
        evs.sort(key=lambda ev: (ev.get("t_ms") or 0, ev["_i"]))
        local: dict[str, dict[int, int]] = {key: {} for key in DOT_BASE}
        for event in evs:
            if event.get("kind") == "effect" and event.get("stacks") is not None and event.get("change") in (1, 2):
                target, effect = event.get("target"), event.get("effect")
                for key, (eid, _attack, _pct) in DOT_BASE.items():
                    if effect == eid:
                        local[key][target] = event["stacks"]
                if effect == MARK:
                    side = side_of[session].get(target)
                    if side is not None:
                        team_mark[(session, side)] = event["stacks"]
            elif event.get("kind") == "damage" and event.get("skill") == TICK_SKILL and event.get("damage"):
                target = event.get("target")
                side = side_of[session].get(target)
                max_hp = hp_max[session].get(target)
                conf = conf_of[session].get(target)
                types = form_types.get(conf)
                if not max_hp or side is None or not types:
                    continue
                if team_mark[(session, side)] > 0:
                    continue
                stacks = {key: local[key].get(target, carry[key][(session, target)]) for key in DOT_BASE}
                expects = []
                for key, (_eid, attack, pct) in DOT_BASE.items():
                    if stacks[key]:
                        expects.append(int(max_hp * pct * stacks[key] * type_multiplier(chart, attack, types)))
                if not expects:
                    continue
                samples.append(
                    {
                        "session": session,
                        "turn": turn,
                        "cluster": target,
                        "pet": PET_NAMES.get(conf),
                        "trait": conf_trait.get(conf),
                        "types": types,
                        "poison": stacks["poison"],
                        "burn": stacks["burn"],
                        "maxHp": max_hp,
                        "damage": event["damage"],
                        "expected": expects,
                    }
                )
        for key in DOT_BASE:
            for target, value in local[key].items():
                carry[key][(session, target)] = value

    hit = [s for s in samples if s["damage"] in s["expected"]]
    miss = [s for s in samples if s["damage"] not in s["expected"]]
    rate = f"{len(hit) / len(samples) * 100:.1f}%" if samples else "-"
    print(f"DOT tick 校验（毒 3% / 燃 2% × 属性克制）：tick 行 {len(samples)}，命中 {len(hit)} = {rate}")
    for s in miss[:10]:
        print(
            f"  残差 {s['session']} T{s['turn']} {s['pet'] or s['cluster']}{s['types']} "
            f"毒={s['poison']} 燃={s['burn']} maxHp={s['maxHp']} 实际={s['damage']} 期望={s['expected']}"
        )
    if args.detail:
        for s in samples:
            print(
                f"  {s['session']} T{s['turn']} {s['pet']}〔{s['trait']}〕{s['types']} "
                f"毒={s['poison']} 燃={s['burn']} maxHp={s['maxHp']} 实际={s['damage']} 期望={s['expected']}"
            )
    if args.check:
        if len(miss) > MAX_RESIDUAL:
            print(f"[tick-gate] 残差 {len(miss)} > 阈值 {MAX_RESIDUAL}", file=sys.stderr)
            return 1
        print(f"[tick-gate] 残差 {len(miss)} ≤ 阈值 {MAX_RESIDUAL}（允许：±1 取整 / 层数口径）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
