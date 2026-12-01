#!/usr/bin/env python3
"""伤害域量级诊断（ADR-434 · **不是判定**）。

## 这是什么

回答一个只能靠数据说话的问题：把我方六维与克制表接进回放之后，引擎的**伤害数值**
离协议还有多远？输出偏差分布（engine/protocol 比值），不做对错结论。

## 为什么不能判定

`Comparable.ok`（伤害域资格）要求 `stats_injected ∧ type_chart == Table`，而
`stats_injected` 需要**双侧每只已揭示精灵**都有六维——协议**回合帧的敌侧结构性
不带六维**（解析层单点注释，实测 1/642），且能量初值协议不给（`energy_init = Default10`）。
⇒ 伤害域在本契约下**永远不会 ok**，任何「引擎伤害错」的结论都只能建立在近似输入上。
本脚本因此只报分布，并把三个缺口打印在标题里。

## 用法

```
python -I tools/proofs/damage_domain_diagnose.py [--session s060 ...]
```
"""

from __future__ import annotations

import argparse
import collections
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from count_domain_compare import CASTS, DATASET, corpus_dir, find_probe, run_probe  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="伤害域量级诊断（非判定）")
    parser.add_argument("--session", action="append", default=None)
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    facts_bin = find_probe("replay_facts_probe")
    engine_bin = find_probe("engine_replay_probe")
    bundle_bin = find_probe("bundle_replay_probe")
    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))

    # 协议侧：session → turn → side 无关的 [(actor, skill, hit_count, damage_sum, skill_name)]
    proto: dict[str, dict[int, list[tuple]]] = collections.defaultdict(lambda: collections.defaultdict(list))
    for line in CASTS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        record = json.loads(line)
        for target in record["targets"]:
            seq = [d for d in (target.get("damage_sequence") or []) if isinstance(d, (int, float)) and d > 0]
            proto[record["session"]][record["turn"] or 0].append(
                (record["actor"], record["skill"], target["hit_count"], sum(seq), record.get("skill_name"))
            )

    rows = []
    tmp = ROOT / "_tmp_dmg.json"
    for source, session in session_map.items():
        if args.session and session not in args.session:
            continue
        path = corpus_dir(source)
        if path is None:
            continue
        facts = json.dumps(run_probe(facts_bin, {"mode": "corpus", "path": str(path)})["facts"], ensure_ascii=False)
        run_probe(engine_bin, {"mode": "corpus", "path": str(path), "facts": facts, "anchor": "start", "bundle_out": str(tmp)})
        out = run_probe(bundle_bin, {"bundle": str(tmp), "watch_status": True, "anchor": "each_turn"})
        bundle = json.loads(tmp.read_text(encoding="utf-8"))
        cluster_side: dict[int, int] = {}
        for side_idx, seed in enumerate(bundle.get("sides", [])):
            for pet in seed.get("pets", []):
                if pet.get("cluster") is not None:
                    cluster_side[int(pet["cluster"])] = side_idx
        for row in out["count_domain_rows"]:
            turn, side = row["turn"], row["side"]
            cands = [p for p in proto.get(session, {}).get(turn, []) if cluster_side.get(p[0], -1) == side]
            if not cands:
                continue
            # 按段数对上（伤害域不依赖名字归一；段数是已证字段）
            named = [c for c in cands if c[2] == row["engine_hit_count"]]
            if not named:
                continue
            engine_dmg = row.get("engine_damage") or 0
            proto_dmg = max(c[3] for c in named)
            if proto_dmg <= 0:
                continue
            rows.append((session, turn, side, engine_dmg, proto_dmg, engine_dmg / proto_dmg))
        tmp.unlink(missing_ok=True)
        if args.limit and len(rows) >= args.limit:
            break

    print("⚠ 伤害域量级诊断（**不是判定**）：前提缺口 = 敌方六维结构性缺失 + 能量初值 Default10")
    print(f"样本：{len(rows)} 次施放（段数已对上、协议伤害 > 0）")
    if not rows:
        return 0
    ratios = [r[5] for r in rows]
    ratios_sorted = sorted(ratios)
    print(f"比值 engine/protocol：min={ratios_sorted[0]:.3f} p25={ratios_sorted[len(ratios_sorted)//4]:.3f} "
          f"median={ratios_sorted[len(ratios_sorted)//2]:.3f} p75={ratios_sorted[3*len(ratios_sorted)//4]:.3f} "
          f"max={ratios_sorted[-1]:.3f}")
    buckets = collections.Counter()
    for r in ratios:
        if abs(r - 1.0) < 0.001:
            buckets["完全相等"] += 1
        elif 0.95 <= r <= 1.05:
            buckets["±5%"] += 1
        elif 0.9 <= r <= 1.1:
            buckets["±10%"] += 1
        elif 0.7 <= r <= 1.3:
            buckets["±30%"] += 1
        else:
            buckets["超过 ±30%"] += 1
    print("分布：", dict(buckets))
    worst = sorted(rows, key=lambda r: -abs(r[5] - 1.0))[:8]
    print("偏差最大（session T side engine/protocol = ratio）：")
    for sess, turn, side, e, p, ratio in worst:
        print(f"  {sess} T{turn} side{side} {e}/{p} = {ratio:.3f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
