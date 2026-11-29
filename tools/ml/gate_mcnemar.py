#!/usr/bin/env python3
"""ADR-058/175/179 对弈闸：同 seed 双臂配对 McNemar。

用法（双臂必须同 seed、同局数，仅交换模型所在侧）：
  python tools/ml/gate_mcnemar.py \
    --arm-a tools/ml/training_data/gate/A_model_side0 \
    --arm-b tools/ml/training_data/gate/B_model_side1 \
    --min-winrate 0.55

口径：
- arm-a：agent0 = 模型（模型在 side0）；arm-b：agent1 = 模型（模型在 side1）。
- 按 game_index 配对（同 seed 下同一 game_index = 同一初始局面/随机流）。
- b = A 模型胜 & B 模型负；c = A 模型负 & B 模型胜；用精确二项（n<25）或
  chi-square(df=1, 连续性校正) 计算双侧 p 值。
- 通过条件（默认）：配对局数 >= 100、合并胜率 >= min-winrate、p < alpha。
- 只输出 stdout；需要落盘时由调用方重定向（避免任意路径写入）。
"""

import argparse
import csv
import glob
import json
import math
import os
import sys


def read_games(run_dir):
    """返回 {game_index: winner_idx}；同一 game_index 的 winner 必须一致。"""
    paths = sorted(glob.glob(os.path.join(run_dir, '*.csv')))
    if not paths:
        raise SystemExit(f'目录内没有 CSV: {run_dir}')
    games = {}
    for path in paths:
        with open(path, encoding='utf-8', newline='') as f:
            for row in csv.DictReader(f):
                gi = int(row['game_index'])
                winner = int(row['winner_idx'])
                prev = games.get(gi)
                if prev is None:
                    games[gi] = winner
                elif prev != winner:
                    raise SystemExit(f'{path}: game {gi} winner 不一致（{prev} vs {winner}）')
    return games


def mcnemar_exact_or_chi2(b, c):
    n = b + c
    if n == 0:
        return 1.0
    if n < 25:
        tail = sum(math.comb(n, k) for k in range(0, min(b, c) + 1)) / (2 ** n)
        return min(1.0, 2.0 * tail)
    chi2 = (abs(b - c) - 1) ** 2 / n
    return math.erfc(math.sqrt(chi2 / 2.0))  # chi-square df=1 的生存函数


def main():
    ap = argparse.ArgumentParser(description='同 seed 双臂配对 McNemar 对弈闸')
    ap.add_argument('--arm-a', required=True, help='模型在 side0 的批次目录（agent0=模型）')
    ap.add_argument('--arm-b', required=True, help='模型在 side1 的批次目录（agent1=模型）')
    ap.add_argument('--min-games', type=int, default=100, help='最少配对局数（默认 100）')
    ap.add_argument('--min-winrate', type=float, default=0.55, help='合并胜率闸（默认 0.55）')
    ap.add_argument('--alpha', type=float, default=0.05, help='McNemar p 值闸（默认 0.05）')
    args = ap.parse_args()

    a = read_games(args.arm_a)
    b = read_games(args.arm_b)
    common = sorted(set(a) & set(b))
    if not common:
        raise SystemExit('两臂没有共同 game_index（是否同 seed / 同局数？）')
    if len(common) != len(a) or len(common) != len(b):
        print(f'警告：配对局数 {len(common)}（A={len(a)} B={len(b)}），取交集', file=sys.stderr)

    b_count = c_count = 0
    a_wins = b_wins = 0
    draws = 0
    for gi in common:
        wa, wb = a[gi], b[gi]
        if wa not in (0, 1) or wb not in (0, 1):
            draws += 1
            continue
        a_model_won = wa == 0   # A 臂模型在 side0
        b_model_won = wb == 1   # B 臂模型在 side1
        a_wins += int(a_model_won)
        b_wins += int(b_model_won)
        if a_model_won and not b_model_won:
            b_count += 1
        elif (not a_model_won) and b_model_won:
            c_count += 1

    valid_pairs = len(common) - draws
    if valid_pairs <= 0:
        raise SystemExit('没有有效胜负局（全平局？）')
    pooled_winrate = (a_wins + b_wins) / (2 * valid_pairs)
    p = mcnemar_exact_or_chi2(b_count, c_count)
    passed = (valid_pairs >= args.min_games
              and pooled_winrate >= args.min_winrate
              and p < args.alpha)

    result = {
        'paired_games': len(common),
        'valid_pairs': valid_pairs,
        'model_games': 2 * valid_pairs,
        'draws': draws,
        'model_wins_side0': a_wins,
        'model_wins_side1': b_wins,
        'pooled_winrate': pooled_winrate,
        'discordant_a_only': b_count,
        'discordant_b_only': c_count,
        'mcnemar_p': p,
        'min_games': args.min_games,
        'min_winrate': args.min_winrate,
        'alpha': args.alpha,
        'passed': passed,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if passed else 1


if __name__ == '__main__':
    sys.exit(main())
