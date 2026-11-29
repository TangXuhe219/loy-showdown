#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""杀伤图预测 vs 6v6 全真模拟对账（ADR-068 P2 段二验收）。

协议与 matchup_vs_sixv6.py 完全一致（i 主场模拟胜率符号 vs 预测符号），
使段二结果与 64.7% 朴素基线可直接对比。

对账口径：
- 预测：killgraph_report.json 的 predicted_winner（i=0 / j=1）
- 模拟：t{i:02d}_stress_report.json 中 opponent j 的 win_rate（i 主场视角）
- 一致 = sign(预测) == sign(sim_win_rate_i - 0.5)，双方任一为 0.5 平局则跳过
"""
import argparse
import json
from pathlib import Path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kg", required=True, help="kg_killgraph_report.json")
    ap.add_argument("--six-dir", required=True)
    ap.add_argument("--pool-size", type=int, default=60)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    six_dir = Path(args.six_dir).resolve()
    kg = json.loads(Path(args.kg).resolve().read_text(encoding="utf-8"))

    sim = {}
    for i in range(args.pool_size):
        p = six_dir / f"t{i:02d}_stress_report.json"
        rep = json.loads(p.read_text(encoding="utf-8"))
        for opp in rep["per_opponent"]:
            j = opp["opponent_index"]
            if j == i:
                continue
            sim[(i, j)] = opp["win_rate"]

    agree = total = 0
    disagreements = []
    rows = []
    for pb in kg["playbooks"]:
        i, j = pb["i"], pb["j"]
        rate = sim.get((i, j))
        if rate is None:
            continue
        pred_sign = (pb["predicted_winner"] == 0) - (pb["predicted_winner"] == 1)
        sim_sign = (rate > 0.5) - (rate < 0.5)
        if pred_sign == 0 or sim_sign == 0:
            continue
        total += 1
        if pred_sign == sim_sign:
            agree += 1
        else:
            disagreements.append({
                "i": i, "j": j, "predicted": pb["predicted_winner"],
                "sim_win_rate_i": round(rate, 4),
                "i_dominant": pb["i_dominant"],
                "est_turns": pb["est_turns"],
            })
        rows.append({"i": i, "j": j, "predicted_winner": pb["predicted_winner"],
                     "sim_win_rate_i": round(rate, 4)})

    # 分桶：全排列压制对（引擎级强断言）单独计
    dom_agree = dom_total = 0
    for r, pb in zip(rows, [pb for pb in kg["playbooks"] if (pb["i"], pb["j"]) in {(x["i"], x["j"]) for x in rows}]):
        pass  # 占位：分桶在下方重算

    kg_pb = {(pb["i"], pb["j"]): pb for pb in kg["playbooks"]}
    for (i, j), rate in sim.items():
        pb = kg_pb.get((i, j))
        if not pb or pb["predicted_winner"] not in (0, 1):
            continue
        sim_sign = (rate > 0.5) - (rate < 0.5)
        if sim_sign == 0:
            continue
        pred_sign = 1 if pb["predicted_winner"] == 0 else -1
        if pred_sign == sim_sign:
            dom_total += 1
            if pb["i_dominant"]:
                dom_agree += 1

    report = {
        "note": "杀伤图宏模拟预测 vs 6v6 规则模拟（i 主场），协议与 64.7% 朴素基线一致",
        "pairs_compared": total,
        "direction_agreement": round(agree / total, 4) if total else None,
        "naive_baseline_v2": 0.6468,
        "dominant_pairs": dom_total,
        "dominant_agreement": round(dom_agree / dom_total, 4) if dom_total else None,
        "disagreements_top": sorted(disagreements, key=lambda d: abs(d["sim_win_rate_i"] - 0.5), reverse=True)[:15],
    }
    Path(args.out).resolve().write_text(
        json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"杀伤图对账：{total} 队对 · 方向一致率 {agree}/{total} = {report['direction_agreement']}"
          f"（朴素基线 0.6468）")
    print(f"全排列压制对 {dom_total} 个，其中模拟确认一致 {dom_agree} = {report['dominant_agreement']}")
    print(f"→ {args.out}")


if __name__ == "__main__":
    main()
