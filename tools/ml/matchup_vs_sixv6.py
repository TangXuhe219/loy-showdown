#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""单挑矩阵 vs 6v6 全真模拟对账（ADR-068 P1 内部一致性闸）。

对每个阵容对 (i<j)：
- 单挑矩阵口径：36 场 1v1 单挑的净胜差 margin（matchup_pairs.csv 聚合）
- 6v6 口径：stress 轮转模拟胜率（每对 games_per_opponent 局）
产出：方向一致率（胜方判定）、Spearman 相关（margin vs 胜率）、分歧对清单。

真实对局对账（服务端 /analytics/matchups）为最终闸，离线不可得时本口径作内部替代。
"""
import argparse
import csv
import json
from pathlib import Path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pairs", required=True, help="matchup_pairs.csv")
    ap.add_argument("--six-dir", required=True, help="stress 轮转报告目录")
    ap.add_argument("--pool-size", type=int, default=60)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    six_dir = Path(args.six_dir).resolve()

    # 单挑矩阵聚合：pair (i,j) → margin
    margin = {}
    for r in csv.DictReader(open(Path(args.pairs).resolve(), encoding="utf-8")):
        i, j = int(r["i"]), int(r["j"])
        margin[(i, j)] = int(r["winner"] == "0") - int(r["winner"] == "1")  # 占位累加
    # 重算（上面的写法只算了一场）：
    win = {k: [0, 0] for k in margin}
    for r in csv.DictReader(open(Path(args.pairs).resolve(), encoding="utf-8")):
        i, j = int(r["i"]), int(r["j"])
        if r["winner"] == "0":
            win[(i, j)][0] += 1
        elif r["winner"] == "1":
            win[(i, j)][1] += 1
    for k, (a, b) in win.items():
        margin[k] = a - b

    # 6v6 轮转：报告[i] 的 opponent_index j → 胜率（i 视角）
    sim = {}
    for i in range(args.pool_size):
        p = six_dir / f"t{i:02d}_stress_report.json"
        if not p.is_file():
            raise SystemExit(f"缺报告: {p}")
        rep = json.loads(p.read_text(encoding="utf-8"))
        for opp in rep["per_opponent"]:
            j = opp["opponent_index"]
            if j == i:
                continue
            key = (i, j) if i < j else (j, i)
            rate = opp["win_rate"]
            sim.setdefault(key, {})[i] = rate

    rows_out = []
    agree = 0
    total = 0
    ranked = []
    for (i, j), (wa, wb) in sorted(win.items()):
        rates = sim.get((i, j), {})
        if i not in rates or j not in rates:
            continue
        sim_i = rates[i]  # i 胜率（i 为主场视角）
        duel_margin = wa - wb
        duel_sign = (wa > wb) - (wa < wb)
        sim_sign = (sim_i > 0.5) - (sim_i < 0.5)
        if duel_sign == 0 or sim_sign == 0:
            continue
        total += 1
        if duel_sign == sim_sign:
            agree += 1
        else:
            ranked.append((abs(sim_i - 0.5), i, j, wa, wb, sim_i))
        rows_out.append({
            "i": i, "j": j, "duel_wins_i": wa, "duel_wins_j": wb,
            "duel_margin": duel_margin, "sim_win_rate_i": round(sim_i, 4),
        })

    # Spearman（margin vs sim 胜率）
    xs = [r["duel_margin"] for r in rows_out]
    ys = [r["sim_win_rate_i"] for r in rows_out]

    def rank(v):
        order = sorted(range(len(v)), key=lambda k: v[k])
        r = [0.0] * len(v)
        for pos, idx in enumerate(order):
            r[idx] = pos
        return r

    rx, ry = rank(xs), rank(ys)
    n = len(xs)
    mx, my = sum(rx) / n, sum(ry) / n
    cov = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    vx = sum((a - mx) ** 2 for a in rx) ** 0.5
    vy = sum((b - my) ** 2 for b in ry) ** 0.5
    spearman = cov / (vx * vy) if vx and vy else float("nan")

    report = {
        "note": "内部一致性对账（引擎 1v1 单挑 vs 引擎 6v6 模拟，双 rule agent）；真实对局对账待服务端 /analytics/matchups 数据",
        "pairs_compared": total,
        "direction_agreement": round(agree / total, 4) if total else None,
        "spearman_margin_vs_sim": round(spearman, 4),
        "disagreements_top": sorted(ranked, reverse=True)[:10],
        "rows": rows_out,
    }
    out = Path(args.out).resolve()
    out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"对账完成：{total} 队对 · 方向一致率 {agree}/{total} = {report['direction_agreement']} · Spearman {report['spearman_margin_vs_sim']}")
    print(f"→ {out}")


if __name__ == "__main__":
    main()
