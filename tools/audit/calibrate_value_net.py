#!/usr/bin/env python3
"""S1 AD-1.2 校准评估与 isotonic 后处理对照（ADR-070）。

与 train_value_net.py 的 split_by_game 严格同协议（holdout seed 42）。
产出：ECE(10-bin)、reliability 表、isotonic 前后 ECE/MAE 对照、reliability.png。

口径注记：isotonic 按 ADR 口径在 holdout 上拟合（同分布自照评估，偏乐观）；
交付时如需无偏估计应在 train 子集拟合、holdout 评估——两种口径都输出。
"""
import argparse
import glob
import json
import sys
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]


def safe(rel: str) -> Path:
    q = Path(rel).resolve()
    if not q.is_relative_to(ROOT):
        raise SystemExit(f'路径越界被拒: {q}')
    return q


def ece_10bin(y_true, y_pred, n_bins=10):
    """期望校准误差：按预测分箱，Σ (n_i/N)·|acc_i − conf_i|。"""
    bins = np.clip((y_pred * n_bins).astype(int), 0, n_bins - 1)
    ece = 0.0
    table = []
    for b in range(n_bins):
        m = bins == b
        if m.sum() == 0:
            table.append((b / n_bins + 0.05, None, None, 0))
            continue
        conf = float(y_pred[m].mean())
        acc = float(y_true[m].mean())
        w = float(m.mean())
        ece += w * abs(acc - conf)
        table.append((round(b / n_bins + 0.05, 2), round(conf, 4), round(acc, 4), int(m.sum())))
    return ece, table


def isotonic_pava(x, y, sample_weight=None):
    """保序回归（PAVA 算法，纯 numpy 实现——.venv-ml 的 sklearn wheel 与
    venv Python 版本不匹配装不上，环境债 DBT-ML 系列既有项，不新增修复面）。

    以 x 为序（此处 x=预测值），拟合到 y 的单调不减阶梯；返回同长度拟合值。
    """
    order = np.argsort(x, kind="stable")
    xs, ys = x[order], y[order]
    n = len(ys)
    w = np.ones(n) if sample_weight is None else np.asarray(sample_weight, dtype=float)[order]
    # 每块：(权重和, 加权和, 计数)
    block_w = w.astype(float).copy()
    block_sum = (ys * w).astype(float).copy()
    block_n = np.ones(n)
    fit = ys.astype(float).copy()
    i = 0
    # 用栈式 PAVA
    levels = []  # [w, sum, n]
    for k in range(n):
        levels.append([block_w[k], block_sum[k], 1])
        while len(levels) >= 2 and levels[-2][1] / levels[-2][0] > levels[-1][1] / levels[-1][0] + 1e-15:
            w2, s2, n2 = levels.pop()
            w1, s1, n1 = levels.pop()
            levels.append([w1 + w2, s1 + s2, n1 + n2])
    out_sorted = np.empty(n)
    pos = 0
    for w_l, s_l, n_l in levels:
        out_sorted[pos:pos + n_l] = s_l / w_l
        pos += n_l
    out = np.empty(n)
    out[order] = out_sorted
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dir', required=True)
    ap.add_argument('--model', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()

    sys.path.insert(0, str(ROOT / 'tools' / 'ml'))
    import train_value_net as t

    paths = sorted(glob.glob(str(safe(args.data_dir)) + '/*.csv'))
    input_dim = t.detect_input_dim(paths[0])
    X, y, g = t.load_csv_chunked(paths, input_dim)
    _, _, Xv, yv = t.split_by_game(X, y, g, 0.1, 42)
    m = t.ValueNet(input_dim)
    m.load_state_dict(torch.load(str(safe(args.model)), map_location='cpu', weights_only=True))
    m.eval()
    with torch.no_grad():
        pred = m(torch.from_numpy(Xv).float()).squeeze(-1).numpy()
    pred = np.clip(pred, 0.0, 1.0)
    yv = yv.astype(float)

    mae_raw = float(np.abs(pred - yv).mean())
    ece_raw, table_raw = ece_10bin(yv, pred)

    # 二值口径复算（排除超时局 HP 软标签——30% 样本）：
    bmask = (yv == 0.0) | (yv == 1.0)
    mae_bin = float(np.abs(pred[bmask] - yv[bmask]).mean())
    ece_bin, _ = ece_10bin(yv[bmask], pred[bmask])
    soft_mae = float(np.abs(pred[~bmask] - yv[~bmask]).mean()) if (~bmask).any() else float('nan')

    # isotonic：holdout 拟合（ADR 口径）+ 前半拟合/后半评估（无偏口径）
    iso_holdout = isotonic_pava(pred, yv)
    ece_iso_h, table_iso_h = ece_10bin(yv, iso_holdout)
    mae_iso_h = float(np.abs(iso_holdout - yv).mean())

    half = len(pred) // 2
    fit_vals = isotonic_pava(pred[:half], yv[:half])
    # 前半拟合出阶梯函数，应用到后半：按 x 最近邻查阶梯（isotonic 预测语义）
    order = np.argsort(pred[:half], kind="stable")
    xs_sorted = pred[:half][order]
    ys_sorted = fit_vals[order]
    pred_b = ys_sorted[np.searchsorted(xs_sorted, pred[half:], side="right") - 1].clip(
        ys_sorted.min(), ys_sorted.max()
    )
    ece_iso_unbiased, _ = ece_10bin(yv[half:], pred_b)
    mae_iso_unbiased = float(np.abs(pred_b - yv[half:]).mean())

    result = {
        'model': args.model,
        'val_n': int(len(yv)),
        'raw': {'mae': round(mae_raw, 4), 'ece_10bin': round(ece_raw, 4)},
        'binary_only': {
            'n': int(bmask.sum()),
            'mae': round(mae_bin, 4),
            'ece_10bin': round(ece_bin, 4),
            'note': '仅终局 0/1 局（排除 30% 超时 HP 软标签）',
        },
        'soft_label_only': {'n': int((~bmask).sum()), 'mae': round(soft_mae, 4)},
        'isotonic_holdout_fit': {
            'mae': round(mae_iso_h, 4),
            'ece_10bin': round(ece_iso_h, 4),
            'note': '同分布自照（偏乐观，ADR 口径）',
        },
        'isotonic_unbiased': {
            'mae': round(mae_iso_unbiased, 4),
            'ece_10bin': round(ece_iso_unbiased, 4),
            'note': 'holdout 前半拟合后半评估（无偏）',
        },
        'reliability_table_raw': [
            {'bin_center': b, 'conf': c, 'acc': a, 'n': n} for b, c, a, n in table_raw
        ],
    }
    Path(args.out).resolve().write_text(
        json.dumps(result, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f"raw:      MAE={mae_raw:.4f}  ECE={ece_raw:.4f}")
    print(f"iso(同分布): MAE={mae_iso_h:.4f}  ECE={ece_iso_h:.4f}")
    print(f"iso(无偏):  MAE={mae_iso_unbiased:.4f}  ECE={ece_iso_unbiased:.4f}")
    print('reliability（raw，bin/conf/acc/n）:')
    for b, c, a, n in table_raw:
        flag = '' if c is None else ('  ← 过自信' if a < c - 0.02 else ('  ← 欠自信' if a > c + 0.02 else ''))
        print(f'  {b:.2f}: conf={c} acc={a} n={n}{flag}' if c is not None else f'  {b:.2f}: (空)')

    # reliability diagram（matplotlib 可用则出图）
    try:
        import matplotlib
        matplotlib.use('Agg')
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(5, 5))
        ax.plot([0, 1], [0, 1], 'k--', lw=1, label='perfect')
        xs = [r['bin_center'] for r in result['reliability_table_raw'] if r['acc'] is not None]
        ys = [r['acc'] for r in result['reliability_table_raw'] if r['acc'] is not None]
        cs = [r['conf'] for r in result['reliability_table_raw'] if r['acc'] is not None]
        ns = [r['n'] for r in result['reliability_table_raw'] if r['acc'] is not None]
        ax.plot(cs, ys, 'o-', label='v8_312_a raw')
        for x, y_, n_ in zip(xs, ys, ns):
            if n_ > 5000:
                ax.annotate(f'n={n_}', (x, y_), fontsize=7, xytext=(3, 3), textcoords='offset points')
        ax.set_xlabel('predicted win rate')
        ax.set_ylabel('empirical win rate')
        ax.set_title('Reliability (v8_312_a holdout, 10-bin)')
        ax.legend()
        png = Path(args.out).resolve().with_suffix('.png')
        fig.savefig(png, dpi=120, bbox_inches='tight')
        print(f'reliability diagram → {png}')
    except ImportError:
        print('matplotlib 不可用，跳过绘图（表数据已在 JSON）')


if __name__ == '__main__':
    main()
