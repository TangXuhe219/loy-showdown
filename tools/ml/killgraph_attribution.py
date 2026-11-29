#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""杀伤图宏模型归因实验（ADR-068 P2 段二负结果归因）。

同一模拟靶（6v6 规则模拟 i 主场胜率符号），对比预测协议：
A. 静态净胜差 sign(wins_i - wins_j)（朴素基线，已知 64.7%）
B. 宏模拟双方槽序（隔离「HP 结转模型」本身的信号）
C. 宏模拟双方最优（kill_graph MVP 产物，已知 61.7%）
D. B 的 TTK 变体（互灭钳制不同 / 速率取单挑胜方口径）
"""
import argparse
import json
from itertools import permutations
from pathlib import Path


def macro_duel(prim, my_frac, en_frac, cap=200):
    my_rate = prim["dmg"][0] / prim["turns"] / prim["max_hp"][1]
    en_rate = prim["dmg"][1] / prim["turns"] / prim["max_hp"][0]
    if my_rate <= 1e-9 and en_rate <= 1e-9:
        return -1, cap, my_frac
    ttk_en = en_frac / my_rate if my_rate > 1e-9 else float("inf")
    ttk_me = my_frac / en_rate if en_rate > 1e-9 else float("inf")
    loser, ttk = (1, ttk_en) if ttk_en < ttk_me else (0, ttk_me)
    if ttk == float("inf") or ttk >= cap:
        return -1, cap, my_frac
    turns = max(1, int(ttk + 0.9999999))
    lost = en_rate * ttk if loser == 1 else my_rate * ttk
    return loser, turns, max(0.05, 1.0 - lost)


def macro_sim(duels, slots, my_order, en_order, cap=200):
    """duels: dict (a,b) -> prim；返回 (winner, turns)。"""
    my = {a: 1.0 for a in range(slots)}
    en = {b: 1.0 for b in range(slots)}
    mi = ei = 0
    turns = 0
    while mi < slots and ei < slots:
        a, b = my_order[mi], en_order[ei]
        p = duels[(a, b)]
        loser, t, surv = macro_duel(p, my[a], en[b], cap)
        turns += t
        if loser == 0:
            my[a] = 0.0
            mi += 1
            en[b] = surv
        elif loser == 1:
            en[b] = 0.0
            ei += 1
            my[a] = surv
        else:
            my[a] = max(0.05, my[a] * 0.5)
            en[b] = max(0.05, en[b] * 0.5)
            if my[a] <= 0.06 and en[b] <= 0.06:
                return 1, turns
        if turns > cap * 36:
            return 1, turns
    return (0 if ei >= slots else 1), turns


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kg", required=True)
    ap.add_argument("--six-dir", required=True)
    ap.add_argument("--pool-size", type=int, default=60)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    kg = json.loads(Path(args.kg).resolve().read_text(encoding="utf-8"))
    sim = {}
    for i in range(args.pool_size):
        rep = json.loads((Path(args.six_dir).resolve() / f"t{i:02d}_stress_report.json").read_text(encoding="utf-8"))
        for opp in rep["per_opponent"]:
            if opp["opponent_index"] != i:
                sim[(i, opp["opponent_index"])] = opp["win_rate"]

    stats = {k: [0, 0] for k in ["A_naive", "B_slot_macro", "C_both_opt", "D_or_ensemble"]}
    detail = []
    for pb in kg["playbooks"]:
        i, j = pb["i"], pb["j"]
        rate = sim.get((i, j))
        if rate is None or rate == 0.5:
            continue
        slots = pb["est_turns"] and 6
        slots = len(pb["my_order"])
        duels = {(d["a"], d["b"]): d for d in pb["duels"]}
        wins_i = sum(1 for d in pb["duels"] if d["winner"] == 0)
        wins_j = sum(1 for d in pb["duels"] if d["winner"] == 1)

        # A. 静态净胜差
        a_sign = (wins_i > wins_j) - (wins_i < wins_j)
        # B. 宏模拟双槽序
        w_b, _ = macro_sim(duels, slots, list(range(slots)), list(range(slots)))
        b_sign = (w_b == 0) - (w_b == 1)
        # C. 双方最优（报告自带）
        c_sign = (pb["predicted_winner"] == 0) - (pb["predicted_winner"] == 1)
        # D. 集成：A 与 B 一致 → 取一致；分歧 → 取 A（保守）
        d_sign = a_sign if a_sign == b_sign else a_sign

        sim_sign = (rate > 0.5) - (rate < 0.5)
        if sim_sign == 0:
            continue
        for key, s in [("A_naive", a_sign), ("B_slot_macro", b_sign), ("C_both_opt", c_sign), ("D_or_ensemble", d_sign)]:
            stats[key][1] += 1
            if s == sim_sign:
                stats[key][0] += 1
        detail.append({"i": i, "j": j, "sim": rate, "a": a_sign, "b": b_sign, "c": c_sign})

    report = {k: {"agree": v[0], "total": v[1], "rate": round(v[0] / v[1], 4)} for k, v in stats.items()}
    Path(args.out).resolve().write_text(json.dumps({"note": "归因实验：同模拟靶不同预测协议", "results": report}, ensure_ascii=False, indent=1), encoding="utf-8")
    for k, v in report.items():
        print(f"{k}: {v['agree']}/{v['total']} = {v['rate']}")


if __name__ == "__main__":
    main()
