# -*- coding: utf-8 -*-
"""Pilot A 动态状态重建覆盖率探针（prereg v1 §3 动态字段清单）。

从 `battle_pool_v1_rawlinked/events.jsonl` 按 (turn, order) 顺序重放：
- `effect` 行（et=2 ADD/CHANGE/REMOVE，et=3 触发，et=10 链接）→ 每目标 effect_id → stacks；
- `energyChange` 行 → 每目标能量绝对值（energyAfter）；
- `damage` 行 → 在事件时刻采样六字段覆盖情况（buff/status/mark/weather/energy/cooldown）。

只读离线分析，不写引擎态、不宣称「完整动态态」；覆盖率不足时按 prereg §3
只允许 `channel_local` / `method_uncovered`，表 2 复现率维持 blocked。

用法：
    python tools/ml/pilot_a_dynamic_state_probe.py
"""

from __future__ import annotations

import collections
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POOL = Path("D:/VScodeWorkspace/_loy_teardown/battle_pool_v1_rawlinked/events.jsonl")
OUT_JSON = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_dynamic_state_coverage_v1.json"
OUT_MD = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_dynamic_state_coverage_v1.md"

SEED = 20261226
ANOMALY_N = 30
REGULAR_N = 30
STATUS_EFFECT_IDS = {20070010, 20070011, 20070012, 20070020}
MARK_EFFECT_IDS = {20070011, 20070012}  # 毒印记家族（保守口径，仅作覆盖估计）


def select_sample() -> tuple[set[str], set[str]]:
    anomaly: set[str] = set()
    all_b: set[str] = set()
    for line in POOL.open(encoding="utf-8"):
        x = json.loads(line)
        if x.get("event_kind") != "damage":
            continue
        b = x["battle_key"]
        all_b.add(b)
        f = x.get("fields") or {}
        if f.get("skill") in (0, None, "0") or f.get("actorSlot") == f.get("target"):
            anomaly.add(b)
    regular = all_b - anomaly
    rng = random.Random(SEED)
    return set(rng.sample(sorted(anomaly), ANOMALY_N)), set(rng.sample(sorted(regular), REGULAR_N))


def main() -> int:
    anomaly, regular = select_sample()
    chosen = anomaly | regular
    by_battle: dict[str, list[dict]] = collections.defaultdict(list)
    for line in POOL.open(encoding="utf-8"):
        x = json.loads(line)
        if x["battle_key"] in chosen:
            by_battle[x["battle_key"]].append(x)

    cov = collections.Counter()
    total = 0
    effect_id_seen = collections.Counter()
    for battle_key, rows in by_battle.items():
        rows.sort(key=lambda r: (r.get("turn") or 0, r.get("order") or 0))
        effects: dict[object, dict[int, int]] = collections.defaultdict(dict)
        energy: dict[object, int] = {}
        turn_effect_seen: set[int] = set()
        for r in rows:
            kind = r.get("event_kind")
            f = r.get("fields") or {}
            turn = r.get("turn")
            if kind == "effect":
                turn_effect_seen.add(turn)
                target = f.get("target")
                eid = f.get("effect")
                if target is None or eid is None:
                    continue
                effect_id_seen[eid] += 1
                change = f.get("change")
                stacks = f.get("stacks")
                if change == 3:  # REMOVE
                    effects[target].pop(eid, None)
                elif isinstance(stacks, int) and stacks > 0:
                    effects[target][eid] = stacks
                elif eid not in effects[target]:
                    effects[target].setdefault(eid, 0)
            elif kind == "energyChange":
                target = f.get("target")
                after = f.get("energyAfter")
                if target is not None and isinstance(after, int):
                    energy[target] = after
            elif kind == "cast":
                # 协议权威能量终值优先，其次按 delta 从初值 10 累加（engine_replay_probe 口径）。
                actor = f.get("actorSlot")
                after = f.get("energyAfter")
                delta = f.get("energyDelta")
                if actor is not None:
                    if isinstance(after, int):
                        energy[actor] = after
                    elif isinstance(delta, int):
                        energy[actor] = max(0, energy.get(actor, 10) + delta)
            elif kind == "damage":
                total += 1
                target = f.get("target")
                actor = f.get("actorSlot")
                active = effects.get(target, {})
                has_buff = target in effects and len(active) > 0
                has_status = any(e in STATUS_EFFECT_IDS and s > 0 for e, s in active.items())
                has_mark = any(e in MARK_EFFECT_IDS and s > 0 for e, s in active.items())
                has_energy = actor in energy
                # 协议流无 weather / cooldown 对应 event_kind ⇒ 恒 0（如实记录）
                has_weather = False
                has_cooldown = False
                for k, ok in [
                    ("buff", has_buff),
                    ("status", has_status),
                    ("mark", has_mark),
                    ("weather", has_weather),
                    ("energy", has_energy),
                    ("cooldown", has_cooldown),
                ]:
                    if ok:
                        cov[k] += 1
                if all([has_buff, has_status, has_mark, has_weather, has_energy, has_cooldown]):
                    cov["all_six"] += 1

    res = {
        "schema": "damage_attribution_pilot_a_dynamic_state_coverage/v1",
        "prereg": "docs/evals/lineup/damage_attribution_pilot_a_prereg_v1.json §3",
        "sample": {"seed": SEED, "anomaly": len(anomaly), "regular": len(regular), "damage_rows": total},
        "coverage": {k: {"rows": cov[k], "rate": round(cov[k] / total, 4) if total else None}
                     for k in ("buff", "status", "mark", "weather", "energy", "cooldown", "all_six")},
        "effect_ids_distinct": len(effect_id_seen),
        "effect_ids_top": effect_id_seen.most_common(10),
        "verdict": {
            "table2_repro_rate": "blocked_on_dynamic_state_reconstruction",
            "reason": "cooldown 与 weather 在 battle_pool/v1 事件流无对应 event_kind，且 buff/status/mark 仅覆盖部分伤害时刻；engine_replay_probe 亦不建模眩晕/冷却/buff。",
            "degradation": "按 prereg §3 仅允许 channel_local / method_uncovered，不宣称 state_counterfactual 或精确反事实。",
        },
        "compliance": "✅ 符合 L1-016/018/019、L3-001~003（只读离线覆盖率估计，不冒充完整动态态）",
    }
    OUT_JSON.write_text(json.dumps(res, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Pilot A 动态状态覆盖率探针 v1（2026-12-26）",
        "",
        f"- 样本：seed={SEED}，异常层 {len(anomaly)} + 常规层 {len(regular)} 局，damage 行 {total}",
        "| 字段 | 行 | 覆盖率 |",
        "|---|---:|---:|",
    ]
    for k, v in res["coverage"].items():
        lines.append(f"| `{k}` | {v['rows']} | {v['rate']} |")
    lines += [
        "",
        "- 结论：**表 2 复现率仍 blocked**——`cooldown`/`weather` 在事件流无对应 kind，buff/status/mark 仅部分覆盖；按 prereg §3 降级 `channels[]` 为描述统计。",
        "",
        res["compliance"],
    ]
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
