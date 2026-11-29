#!/usr/bin/env python3
"""价值网同协议评估(可复用):最佳权重 × 按局切 holdout(seed 42)。

与 train_value_net.py 的 split_by_game 严格同协议,数字可与历史模型直接对比。
用法: python tools/audit/eval_value_net.py --data-dir tools/ml/training_data/xxx --model tools/ml/models/yyy/value_net.pt --tag v6
"""
import argparse
import glob
import sys
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]


def safe(rel: str) -> Path:
    # 相对路径按调用方 CWD 解析(与常规 CLI 一致),再校验落在仓库内
    q = Path(rel).resolve()
    if not q.is_relative_to(ROOT):
        raise SystemExit(f'路径越界被拒: {q}')
    return q


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dir', required=True)
    ap.add_argument('--model', required=True)
    ap.add_argument('--tag', default='model')
    args = ap.parse_args()

    sys.path.insert(0, str(ROOT / 'tools' / 'ml'))  # 仓库根固定锚点(非输入,无越界面)
    import train_value_net as t

    paths = sorted(glob.glob(str(safe(args.data_dir)) + '/*.csv'))
    input_dim = t.detect_input_dim(paths[0])
    X, y, g = t.load_csv_chunked(paths, input_dim)
    _, _, Xv, yv = t.split_by_game(X, y, g, 0.1, 42)
    m = t.ValueNet(input_dim)
    # weights_only=True:仅允许张量反序列化(state_dict 本就是纯张量),
    # 消除 pickle 反序列化任意代码执行面(Mimosa L2);模型文件为本仓自产。
    m.load_state_dict(torch.load(str(safe(args.model)), map_location='cpu', weights_only=True))
    m.eval()
    with torch.no_grad():
        pred = m(torch.from_numpy(Xv).float()).squeeze(-1).numpy()
    mae = float(np.abs(pred - yv).mean())
    mse = float(((pred - yv) ** 2).mean())
    print(f'{args.tag}: val_n={len(yv)} val_mae={mae:.4f} val_mse={mse:.6f}')


if __name__ == '__main__':
    main()
