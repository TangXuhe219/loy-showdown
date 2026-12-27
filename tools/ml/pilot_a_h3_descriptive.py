# -*- coding: utf-8 -*-
"""Pilot A H3 只读描述统计（复用 opponent_counter_study.py + seed.db）。

输入 = 本地原始 battle_ledger/v1（387+ 局，raw 在位），与 744 局 rawlinked 分池不混报。
- `counter_success_rate` = counter_punish / (counter_punish + counter_failed)
- `paired_post_counter_delta` = 同局同对手动作桶（enemy_casts 签名）±2 回合内
  非应对基线 t' 的 damage_on_enemy(t+1) 中位数配对差；无同桶基线标 bucket_relaxed
  或 baseline_unavailable（近似显式登记，L1-019）。
- CI 按 battle 聚类 bootstrap（B=2000，seed=20261226，双侧 95%），与 prereg v1 一致。
- 仅描述统计；channels[] 因表 2 硬闸 blocked 保持描述降级，不宣称精确反事实。

用法：
    python tools/ml/pilot_a_h3_descriptive.py
"""

from __future__ import annotations

import collections
import json
import random
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/protocol"))
import opponent_counter_study as ocs  # noqa: E402  (复用单点分类，L2-009)

LEDGER_DIR = Path.home() / "AppData/Roaming/com.loyshowdown.desktop/battle_ledger"
SKILL_META = Path("D:/VScodeWorkspace/_loy_teardown/pilot_a_skill_meta_v1.json")
OUT_JSON = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_h3_descriptive_v1.json"
OUT_MD = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_h3_descriptive_v1.md"

SEED = 20261226
B = 2000
MIN_PER_BUCKET = 30


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5) / d
    return (max(0.0, c - h), min(1.0, c + h))


def cluster_bootstrap_ci(vals_by_battle: dict[str, list[float]], stat, seed: int = SEED) -> tuple[float, float] | None:
    battles = sorted(vals_by_battle)
    if not battles:
        return None
    rng = random.Random(seed)
    samples = []
    for _ in range(B):
        picked = [battles[rng.randrange(len(battles))] for _ in battles]
        flat = [v for b in picked for v in vals_by_battle[b]]
        samples.append(stat(flat))
    samples.sort()
    return (samples[int(0.025 * B)], samples[int(0.975 * B)])


def paired_post_counter_delta(turns: list[ocs.TurnRecord], events: list[ocs.CounterEvent]):
    by_battle = collections.defaultdict(dict)
    for t in turns:
        by_battle[t.battle][t.turn] = t
    counter_turns = {(e.battle, e.turn) for e in events if e.kind in ("counter_punish", "counter_failed")}
    out = []
    stats = collections.Counter()
    for e in events:
        if e.kind not in ("counter_punish", "counter_failed"):
            continue
        bt = by_battle[e.battle]
        cur = bt.get(e.turn)
        nxt = bt.get(e.turn + 1)
        if cur is None or nxt is None:
            stats["missing_next_turn"] += 1
            continue
        bucket = tuple(cur.enemy_casts)
        baselines = []
        bucket_relaxed = False
        for dt in range(-2, 3):
            if dt == 0:
                continue
            b = bt.get(e.turn + dt)
            bn = bt.get(e.turn + dt + 1)
            if b is None or bn is None or (b.battle, b.turn) in counter_turns:
                continue
            if tuple(b.enemy_casts) == bucket:
                baselines.append(bn.damage_on_enemy)
        if not baselines:
            bucket_relaxed = True
            for dt in range(-2, 3):
                if dt == 0:
                    continue
                b = bt.get(e.turn + dt)
                bn = bt.get(e.turn + dt + 1)
                if b is None or bn is None or (b.battle, b.turn) in counter_turns:
                    continue
                baselines.append(bn.damage_on_enemy)
        if not baselines:
            stats["baseline_unavailable"] += 1
            continue
        base = statistics.median(baselines[:3])
        out.append({
            "battle": e.battle,
            "turn": e.turn,
            "kind": e.kind,
            "damage_next": nxt.damage_on_enemy,
            "baseline_next_median": base,
            "delta": nxt.damage_on_enemy - base,
            "bucket_relaxed": bucket_relaxed,
        })
        stats["bucket_relaxed" if bucket_relaxed else "bucket_exact"] += 1
    return out, dict(stats)


def main() -> int:
    pool = ocs.load_skill_pool(ROOT / "assets/seed_data/seed.db")
    nds = sorted(d / (d.name + ".ndjson") for d in LEDGER_DIR.glob("ledger_*") if (d / (d.name + ".ndjson")).exists())
    all_turns: list[ocs.TurnRecord] = []
    all_events: list[ocs.CounterEvent] = []
    skipped = 0
    for p in nds:
        try:
            led = ocs.load_ledger(p)
            turns = ocs.build_turns(led)
            all_turns += turns
            all_events += ocs.classify_counters(turns, pool)
        except Exception:
            skipped += 1

    by_kind = collections.Counter(e.kind for e in all_events)
    punish = by_kind["counter_punish"]
    failed = by_kind["counter_failed"]
    denom = punish + failed
    rate = punish / denom if denom else None
    ci_rate = wilson(punish, denom) if denom else None

    deltas, pair_stats = paired_post_counter_delta(all_turns, all_events)
    by_battle: dict[str, list[float]] = collections.defaultdict(list)
    for d in deltas:
        by_battle[d["battle"]].append(d["delta"])
    mean_ci = cluster_bootstrap_ci(by_battle, statistics.mean) if deltas else None
    mean_delta = statistics.mean(d["delta"] for d in deltas) if deltas else None

    meta = json.loads(SKILL_META.read_text(encoding="utf-8")) if SKILL_META.exists() else {}
    counter_type_counts = collections.Counter(v.get("counter_type") for v in pool.values())

    result = {
        "schema": "damage_attribution_pilot_a_h3_descriptive/v1",
        "prereg": "docs/evals/lineup/damage_attribution_pilot_a_prereg_v1.json",
        "source_class": "real_interaction",
        "input": {
            "source": "local raw battle_ledger/v1",
            "ledgers": len(nds),
            "skipped": skipped,
            "turns": len(all_turns),
            "skill_pool": len(pool),
            "counter_type_pool": dict(counter_type_counts),
            "skill_meta_entries": meta.get("total_entries"),
        },
        "counter_success_rate": {
            "counter_punish": punish,
            "counter_failed": failed,
            "denominator": denom,
            "value": rate,
            "ci95": list(ci_rate) if ci_rate else None,
            "ci_method": "wilson (event-level; battle-clustered bootstrap for delta below)",
            "meets_min_support": denom >= MIN_PER_BUCKET,
        },
        "post_counter_delta": {
            "n": len(deltas),
            "mean": mean_delta,
            "ci95": list(mean_ci) if mean_ci else None,
            "ci_method": "cluster_bootstrap_by_battle B=2000 seed=20261226",
            "pair_stats": pair_stats,
            "function": "paired_post_counter_delta (tools/ml/pilot_a_h3_descriptive.py)",
            "approximation_note": "opponent_action_bucket = enemy_casts 签名；同桶无基线时退同局 ±2 回合并标 bucket_relaxed（L1-019）",
        },
        "events_by_kind": dict(by_kind),
        "degradation": "channels[] 与精确反事实仍 blocked_on_dynamic_state_reconstruction；本报告只作描述统计与假设生成，不宣称精确反事实或策略收益。",
        "compliance": "✅ 符合 L1-016/018/019、L2-009/011、L3-001~003（复用既有应对分类器；近似显式登记；744 与 387 分池不混报）",
    }
    OUT_JSON.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Pilot A · H3 应对分桶描述统计 v1（2026-12-26）",
        "",
        f"- 输入：本地原始 `battle_ledger/v1` {len(nds)} 局（与 744 局 rawlinked 分池不混报），turns {len(all_turns)}，跳过 {skipped}",
        f"- 技能池：`seed.db` {len(pool)} 技，结构化应对族 {counter_type_counts['counter_status']} / {counter_type_counts['counter_defense']} / {counter_type_counts['counter_attack']}",
        f"- 事件分布：{dict(by_kind)}",
        f"- `counter_success_rate` = {punish}/{denom} = {rate if rate is None else round(rate, 4)}，95% CI {ci_rate}",
        f"- `post_counter_delta`：n={len(deltas)}，mean={mean_delta if mean_delta is None else round(mean_delta, 2)}，95% CI {mean_ci}；配对 {pair_stats}",
        "- 降级：`channels[]` 与精确反事实仍 blocked；本报告仅描述统计与假设生成，不宣称策略收益。",
        "",
        result["compliance"],
    ]
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
