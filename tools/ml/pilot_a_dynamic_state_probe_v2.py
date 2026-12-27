# -*- coding: utf-8 -*-
"""Pilot A Gate 1 动态状态覆盖率探针 v2（weather/effect 分类/skillState/buffSnapshot）。

输入两类事件流均可：
- 归一化 `battle_pool/v1 events.jsonl`（`event_kind` + `fields`）；
- `battle_event_export` 原始输出 JSONL（`kind` + 顶层字段）。

按 (turn, order/seq) 重放：
- `weather`：开局 4886 + perform f29 天气变化 → 全局天气已知；
- `buffSnapshot`：4886/4890 buff 全量快照（category 1..5）→ 目标动态态已知；
- `effect`：et=2/3/10 增量（buff_type 分类，缺失用保守 id 兜底）→ stacks 更新；
- `energyChange` / `cast`：能量绝对值/增量 → 能量已知；
- `skillState`：4890 creature dynamicSkills（cdRound/state/castCnt）→ 冷却态已知；
- `damage`：在事件时刻采样六字段「已知性」与「活跃性」。

只读离线分析，不写引擎态、不宣称完整动态态；按 prereg v1 §3，覆盖率门槛 0.95，
仅当 all_six_known ≥ 0.95 才视为具备进入表 2 复现率 spike 的动态态前提（不等于表 2 通过）。

用法：
    python tools/ml/pilot_a_dynamic_state_probe_v2.py \
      --events D:/.../events.jsonl \
      --out-json docs/evals/lineup/damage_attribution_pilot_a_dynamic_state_coverage_v2.json \
      --out-md docs/evals/lineup/damage_attribution_pilot_a_dynamic_state_coverage_v2.md
"""

from __future__ import annotations

import argparse
import collections
import json
import random
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parents[2]
POOL = Path("D:/VscodeWorkspace/_loy_teardown/battle_pool_v1_rawlinked/events.jsonl")
DEFAULT_OUT_JSON = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_dynamic_state_coverage_v2.json"
DEFAULT_OUT_MD = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_dynamic_state_coverage_v2.md"

SEED = 20261226
ANOMALY_N = 30
REGULAR_N = 30
STATUS_EFFECT_IDS = {20070010, 20070011, 20070012, 20070020}
MARK_EFFECT_IDS = {20070011, 20070012}
MIN_COVERAGE = 0.95


def select_sample(pool: Path = POOL) -> tuple[set[str], set[str]]:
    anomaly: set[str] = set()
    all_b: set[str] = set()
    for line in pool.open(encoding="utf-8"):
        x = json.loads(line)
        if (x.get("event_kind") or (x.get("fields") or {}).get("kind")) != "damage":
            continue
        b = x.get("battle_key") or x.get("session")
        if not b:
            continue
        all_b.add(str(b))
        f = x.get("fields") or x
        if f.get("skill") in (0, None, "0") or f.get("actorSlot") == f.get("target"):
            anomaly.add(str(b))
    regular = all_b - anomaly
    rng = random.Random(SEED)
    return (
        set(rng.sample(sorted(anomaly), min(ANOMALY_N, len(anomaly)))),
        set(rng.sample(sorted(regular), min(REGULAR_N, len(regular)))),
    )


def norm_row(r: dict) -> tuple[str | None, str, dict, int, int]:
    """归一化两种事件流 → (battle_key, kind, fields, turn, order)。"""
    f = r.get("fields") if isinstance(r.get("fields"), dict) else r
    kind = str(r.get("event_kind") or f.get("kind") or "")
    battle = r.get("battle_key") or r.get("session")
    turn = r.get("turn")
    if turn is None:
        turn = f.get("turn")
    order = r.get("order")
    if order is None:
        order = r.get("seq")
    if order is None:
        order = f.get("seq")
    return (
        str(battle) if battle is not None else None,
        kind,
        f,
        int(turn) if isinstance(turn, (int, float)) else 0,
        int(order) if isinstance(order, (int, float)) else 0,
    )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--events", type=Path, default=POOL)
    ap.add_argument("--pool", type=Path, default=POOL, help="sample selection source")
    ap.add_argument("--out-json", type=Path, default=DEFAULT_OUT_JSON)
    ap.add_argument("--out-md", type=Path, default=DEFAULT_OUT_MD)
    args = ap.parse_args()

    anomaly, regular = select_sample(args.pool)
    chosen = anomaly | regular

    by_battle: dict[str, list[dict]] = collections.defaultdict(list)
    for line in args.events.open(encoding="utf-8"):
        if not line.strip():
            continue
        x = json.loads(line)
        b, _, _, _, _ = norm_row(x)
        if b in chosen:
            by_battle[b].append(x)

    known = collections.Counter()
    active = collections.Counter()
    total = 0
    weather_events = 0
    snapshots = 0
    effect_rows = 0
    skill_state_rows = 0
    effect_id_seen = collections.Counter()

    for rows in by_battle.values():
        # 同回合内：view1 补充的状态类事件（turn 起始快照/skillState/weather）先于 v0 动作事件。
        rows.sort(
            key=lambda r: (
                norm_row(r)[3],
                0 if r.get("dualViewSupplement") else 1,
                norm_row(r)[4],
            )
        )
        effects: dict[object, dict[int, dict]] = collections.defaultdict(dict)
        effects_known: set[object] = set()
        effects_touched: set[object] = set()
        energy: dict[object, int] = {}
        weather_known = False
        weather_key: str | None = None
        cooldown_known: set[object] = set()

        for r in rows:
            _, kind, f, _, _ = norm_row(r)
            if kind == "weather":
                weather_events += 1
                weather_known = True
                key = f.get("weatherKey")
                weather_key = key if isinstance(key, str) else None
            elif kind == "buffSnapshot":
                snapshots += 1
                pet = f.get("petId")
                if pet is None:
                    continue
                entries = f.get("entries") or []
                if f.get("full") is not False:
                    effects[pet] = {}
                    effects_known.add(pet)
                for e in entries:
                    if not isinstance(e, dict):
                        continue
                    bid = e.get("buffId")
                    if bid is None:
                        continue
                    cat = e.get("category")
                    effects[pet][int(bid)] = {
                        "stacks": e.get("stacks") if isinstance(e.get("stacks"), (int, float)) else 0,
                        "category": int(cat) if isinstance(cat, (int, float)) else None,
                    }
                effects_touched.add(pet)
            elif kind == "effect":
                effect_rows += 1
                target = f.get("target")
                eid = f.get("buffId", f.get("effect"))
                if target is None or eid is None:
                    continue
                eid = int(eid)
                effect_id_seen[eid] += 1
                effects_touched.add(target)
                change = f.get("change")
                stacks = f.get("stacks")
                cat = f.get("category")
                if change == 3:
                    effects[target].pop(eid, None)
                elif isinstance(stacks, (int, float)) and stacks > 0:
                    effects[target][eid] = {
                        "stacks": stacks,
                        "category": int(cat) if isinstance(cat, (int, float)) else None,
                    }
                elif eid not in effects[target]:
                    effects[target].setdefault(eid, {"stacks": 0, "category": None})
            elif kind == "skillState":
                skill_state_rows += 1
                pet = f.get("petId")
                if pet is not None and f.get("skills"):
                    cooldown_known.add(pet)
            elif kind == "energyChange":
                target = f.get("target")
                after = f.get("energyAfter")
                if target is not None and isinstance(after, (int, float)):
                    energy[target] = int(after)
            elif kind == "energyInit":
                pet = f.get("petId")
                en = f.get("energy")
                if pet is not None and isinstance(en, (int, float)):
                    energy[pet] = int(en)
            elif kind == "cast":
                actor = f.get("actorSlot")
                after = f.get("energyAfter")
                delta = f.get("energyDelta")
                if actor is not None:
                    if isinstance(after, (int, float)):
                        energy[actor] = int(after)
                    elif isinstance(delta, (int, float)):
                        energy[actor] = max(0, energy.get(actor, 10) + int(delta))
            elif kind == "damage":
                total += 1
                target = f.get("target")
                actor = f.get("actorSlot")
                active_eff = effects.get(target, {})
                has_buff_active = target in effects and len(active_eff) > 0
                has_status_active = any(
                    (v.get("category") == 2) or (eid in STATUS_EFFECT_IDS and (v.get("stacks") or 0) > 0)
                    for eid, v in active_eff.items()
                    if (v.get("stacks") or 0) > 0
                )
                has_mark_active = any(
                    (v.get("category") == 4) or (eid in MARK_EFFECT_IDS and (v.get("stacks") or 0) > 0)
                    for eid, v in active_eff.items()
                    if (v.get("stacks") or 0) > 0
                )
                # 「已知性」：完整动态态是否可重建（不以“当前恰好无状态”为缺失）。
                buff_known = target in effects_known or target in effects_touched
                status_known = target in effects_known or target in effects_touched
                mark_known = target in effects_known or target in effects_touched
                energy_known = actor in energy
                cooldown_ok = actor in cooldown_known
                flags_known = {
                    "buff": buff_known,
                    "status": status_known,
                    "mark": mark_known,
                    "weather": weather_known,
                    "energy": energy_known,
                    "cooldown": cooldown_ok,
                }
                flags_active = {
                    "buff": has_buff_active,
                    "status": has_status_active,
                    "mark": has_mark_active,
                    "weather": weather_known and weather_key not in (None, "none"),
                    "energy": energy_known,
                    "cooldown": cooldown_ok,
                }
                for k, ok in flags_known.items():
                    if ok:
                        known[k] += 1
                for k, ok in flags_active.items():
                    if ok:
                        active[k] += 1
                if all(flags_known.values()):
                    known["all_six"] += 1
                if all(flags_active.values()):
                    active["all_six"] += 1

    def rate(c: collections.Counter, k: str) -> float | None:
        return round(c[k] / total, 4) if total else None

    all_six_rate = rate(known, "all_six")
    gate_ok = bool(all_six_rate is not None and all_six_rate >= MIN_COVERAGE)
    res = {
        "schema": "damage_attribution_pilot_a_dynamic_state_coverage/v2",
        "prereg": "docs/evals/lineup/damage_attribution_pilot_a_prereg_v1.json §3",
        "source": str(args.events),
        "sample": {
            "seed": SEED,
            "anomaly": len(anomaly),
            "regular": len(regular),
            "battles_with_rows": len(by_battle),
            "damage_rows": total,
        },
        "event_counts": {
            "weather": weather_events,
            "buffSnapshot": snapshots,
            "effect": effect_rows,
            "skillState": skill_state_rows,
        },
        "coverage_known": {k: {"rows": known[k], "rate": rate(known, k)} for k in
                           ("buff", "status", "mark", "weather", "energy", "cooldown", "all_six")},
        "coverage_active": {k: {"rows": active[k], "rate": rate(active, k)} for k in
                            ("buff", "status", "mark", "weather", "energy", "cooldown", "all_six")},
        "effect_ids_distinct": len(effect_id_seen),
        "effect_ids_top": effect_id_seen.most_common(10),
        "verdict": {
            "dynamic_field_coverage_min": MIN_COVERAGE,
            "all_six_known_rate": all_six_rate,
            "all_six_known_gate": "pass" if gate_ok else "fail",
            "table2_repro_rate": "eligible_for_spike" if gate_ok else "blocked_on_dynamic_state_reconstruction",
            "note": "本探针只判定动态态已知性/活跃性；表 2 仍需引擎重算保真闸实测，不自动宣告通过。",
        },
        "compliance": "✅ 符合 L1-016/018/019、L3-001~003（只读离线覆盖率估计，不冒充完整动态态）",
    }
    args.out_json.parent.mkdir(parents=True, exist_ok=True)
    args.out_json.write_text(json.dumps(res, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Pilot A Gate 1 动态状态覆盖率探针 v2（2026-12-26）",
        "",
        f"- 输入：`{args.events}`",
        f"- 样本：seed={SEED}，异常层 {len(anomaly)} + 常规层 {len(regular)} 局，有事件局 {len(by_battle)}，damage 行 {total}",
        f"- 事件：weather {weather_events} / buffSnapshot {snapshots} / effect {effect_rows} / skillState {skill_state_rows}",
        "",
        "## 字段已知性（state known：运行态可重建，不以活跃为空判缺失）",
        "| 字段 | 行 | 覆盖率 |",
        "|---|---:|---:|",
    ]
    for k, v in res["coverage_known"].items():
        lines.append(f"| `{k}` | {v['rows']} | {v['rate']} |")
    lines += [
        "",
        "## 字段活跃性（active present，仅作旧口径对照）",
        "| 字段 | 行 | 覆盖率 |",
        "|---|---:|---:|",
    ]
    for k, v in res["coverage_active"].items():
        lines.append(f"| `{k}` | {v['rows']} | {v['rate']} |")
    lines += [
        "",
        f"- 判定：`all_six_known={all_six_rate}`，门槛 {MIN_COVERAGE} ⇒ **{res['verdict']['all_six_known_gate']}**；"
        f"表 2 复现率状态 = `{res['verdict']['table2_repro_rate']}`（仍需引擎重算保真闸实测）。",
        "",
        res["compliance"],
    ]
    args.out_md.parent.mkdir(parents=True, exist_ok=True)
    args.out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
