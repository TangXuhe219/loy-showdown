#!/usr/bin/env python3
"""价值网络离线训练脚本（Phase B）。

从自对弈 CSV 训练数据中学习局面估值函数，输出 ONNX 模型供后续转 TFLite。

数据格式（self_play_output/*.csv）：
  240 列 = 6 元数据（game_index, turn, side_idx, winner_idx, end_reason, label）
         + 234 特征（f0 ~ f233，由 Dart StateEncoder 编码）
  label 语义：胜=1.0，负=0.0，超时=0.5±HP差×0.4，异常=0.5

网络结构：MLP 234→256→128→64→1（ReLU + Sigmoid），与 Dart 端
ai_training_service.dart 的 _buildValueNet 对齐（inputDim 已修正为 234）。

用法：
  python tools/ml/train_value_net.py --data self_play_output/self_play_20260731_2222.csv
  python tools/ml/train_value_net.py --data-dir self_play_output/          # 合并多文件
  python tools/ml/train_value_net.py --data ... --epochs 30 --batch 4096  # 自定义超参
"""

import argparse
import glob
import os
import sys
import time

import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset


# ──────────────────────────────────────────────────
# 常量（与 Dart StateEncoder.kTotalDimension 对齐）
# ──────────────────────────────────────────────────
# v2 起默认 298 维（阶段 A 技能 embedding）。
# v3（2026-08-03）：P2 特征扩展 → 312 维（+共鸣类型 one-hot 6 + 上回合动作历史 6 + 击杀威胁 2）。
# 兼容旧数据：--input-dim 298 或 --input-dim 234 可覆盖。
DEFAULT_INPUT_DIM = 312
META_COLS = 6  # game_index, turn, side_idx, winner_idx, end_reason, label


# ──────────────────────────────────────────────────
# 网络定义
# ──────────────────────────────────────────────────
class ValueNet(nn.Module):
    """局面估值网络：N 维状态 → [0,1] 胜率预测。

    结构与 Dart 端 ai_training_service.dart._buildValueNet 一致：
    N → 256（ReLU）→ 128（ReLU）→ 64（ReLU）→ 1（Sigmoid）

    维度历史：234（v1）→ 298（v2，阶段 A 技能 embedding）→ 312（v3，P2 特征扩展）。
    """

    def __init__(self, input_dim: int = DEFAULT_INPUT_DIM):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(input_dim, 256),
            nn.ReLU(),
            nn.Linear(256, 128),
            nn.ReLU(),
            nn.Linear(128, 64),
            nn.ReLU(),
            nn.Linear(64, 1),
            nn.Sigmoid(),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


# ──────────────────────────────────────────────────
# 数据加载（分块读取，适配 1GB+ CSV）
# ──────────────────────────────────────────────────
def detect_input_dim(csv_path: str) -> int:
    """从 CSV 表头自动检测特征维度（f0, f1, ... 的最大索引 + 1）。"""
    import pandas as pd
    header = pd.read_csv(csv_path, nrows=0).columns.tolist()
    max_idx = -1
    for col in header:
        if col.startswith('f') and col[1:].isdigit():
            idx = int(col[1:])
            if idx > max_idx:
                max_idx = idx
    if max_idx < 0:
        raise ValueError(f'无法从 {csv_path} 检测特征维度（未找到 f0, f1, ... 列）')
    return max_idx + 1


def load_csv_chunked(paths: list[str], input_dim: int, chunk_size: int = 100_000):
    """分块读取 CSV，返回 (features, labels, game_indices) 的 numpy 数组。

    实际实现效果：
    - 逐块读取避免一次性加载 1GB+ 到内存
    - 仅读取数值列（label + f0~f{input_dim-1}）+ 必要元数据（game_index, end_reason）
    - 跳过 end_reason='engine_error' 的样本（标签 0.5 无有效训练信号）
    - 过滤 label 为空的行（防御性）
    """
    import pandas as pd

    all_features = []
    all_labels = []
    all_games = []
    total_rows = 0
    skipped_error = 0

    feature_cols = [f'f{i}' for i in range(input_dim)]
    # 仅读取需要的列，避免 end_reason 等字符串列触发 dtype 冲突
    use_cols = ['game_index', 'end_reason', 'label'] + feature_cols
    col_dtypes = {c: np.float64 for c in feature_cols}
    col_dtypes['label'] = np.float64
    col_dtypes['game_index'] = np.int64

    for path in paths:
        print(f'  读取: {os.path.basename(path)}')
        reader = pd.read_csv(
            path, chunksize=chunk_size,
            usecols=use_cols, dtype=col_dtypes,
        )
        for chunk in reader:
            # 过滤引擎异常样本
            mask = chunk['end_reason'] != 'engine_error'
            skipped_error += (~mask).sum()
            chunk = chunk[mask]

            # 过滤 label 为空的行
            mask = chunk['label'].notna()
            chunk = chunk[mask]

            if len(chunk) == 0:
                continue

            features = chunk[feature_cols].values.astype(np.float32)
            labels = chunk['label'].values.astype(np.float32)
            games = chunk['game_index'].values.astype(np.int64)

            all_features.append(features)
            all_labels.append(labels)
            all_games.append(games)
            total_rows += len(chunk)

    print(f'  有效样本: {total_rows:,}  跳过 engine_error: {skipped_error:,}')

    if total_rows == 0:
        raise ValueError('无有效训练样本')

    X = np.concatenate(all_features, axis=0)
    y = np.concatenate(all_labels, axis=0)
    g = np.concatenate(all_games, axis=0)

    # 维度校验
    if X.shape[1] != input_dim:
        raise ValueError(
            f'数据维度不匹配：期望 {input_dim} 维，实际 {X.shape[1]} 维。'
            f'请使用 --input-dim {X.shape[1]} 或重新生成训练数据。'
        )

    return X, y, g


# ──────────────────────────────────────────────────
# 数据划分（按 game_index 避免同局泄漏）
# ──────────────────────────────────────────────────
def split_by_game(X, y, g, val_ratio=0.1, seed=42):
    """按 game_index 划分训练/验证集，避免同一局的数据同时出现在两个集合中。"""
    rng = np.random.RandomState(seed)
    unique_games = np.unique(g)
    rng.shuffle(unique_games)
    n_val = max(1, int(len(unique_games) * val_ratio))
    val_games = set(unique_games[:n_val].tolist())

    val_mask = np.array([gi in val_games for gi in g])
    train_mask = ~val_mask

    print(f'  训练集: {train_mask.sum():,} 样本 ({len(unique_games) - n_val} 局)')
    print(f'  验证集: {val_mask.sum():,} 样本 ({n_val} 局)')

    return (X[train_mask], y[train_mask],
            X[val_mask], y[val_mask])


# ──────────────────────────────────────────────────
# 训练循环
# ──────────────────────────────────────────────────
def train(model, train_loader, val_loader, epochs, lr, device):
    """训练价值网络，返回每 epoch 的 (train_loss, val_loss, val_mae) 历史。"""
    optimizer = torch.optim.Adam(model.parameters(), lr=lr)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs)
    criterion = nn.MSELoss()

    history = []
    best_val_loss = float('inf')
    best_state = None

    for epoch in range(1, epochs + 1):
        t0 = time.time()

        # ── 训练 ──
        model.train()
        train_loss_sum = 0.0
        train_n = 0
        for xb, yb in train_loader:
            xb, yb = xb.to(device), yb.to(device)
            pred = model(xb).squeeze(-1)
            loss = criterion(pred, yb)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            train_loss_sum += loss.item() * len(xb)
            train_n += len(xb)

        # ── 验证 ──
        model.eval()
        val_loss_sum = 0.0
        val_mae_sum = 0.0
        val_n = 0
        with torch.no_grad():
            for xb, yb in val_loader:
                xb, yb = xb.to(device), yb.to(device)
                pred = model(xb).squeeze(-1)
                val_loss_sum += criterion(pred, yb).item() * len(xb)
                val_mae_sum += (pred - yb).abs().sum().item()
                val_n += len(xb)

        train_loss = train_loss_sum / train_n
        val_loss = val_loss_sum / val_n
        val_mae = val_mae_sum / val_n
        elapsed = time.time() - t0
        lr_now = scheduler.get_last_lr()[0]

        history.append((train_loss, val_loss, val_mae))
        marker = ''
        if val_loss < best_val_loss:
            best_val_loss = val_loss
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}
            marker = ' *'

        print(f'  Epoch {epoch:3d}/{epochs}  '
              f'train_loss={train_loss:.6f}  val_loss={val_loss:.6f}  '
              f'val_mae={val_mae:.4f}  lr={lr_now:.2e}  '
              f'({elapsed:.1f}s){marker}')

        scheduler.step()

    # 恢复最佳权重
    if best_state is not None:
        model.load_state_dict(best_state)
        print(f'  已恢复最佳验证权重 (val_loss={best_val_loss:.6f})')

    return history


# ──────────────────────────────────────────────────
# ONNX 导出
# ──────────────────────────────────────────────────
def export_onnx(model, path, input_dim=DEFAULT_INPUT_DIM):
    """导出 ONNX 模型（opset 17，兼容 onnx2tf 转 TFLite）。"""
    model.eval()
    dummy = torch.zeros(1, input_dim)
    torch.onnx.export(
        model,
        dummy,
        path,
        opset_version=17,
        input_names=['input'],
        output_names=['output'],
        dynamic_axes={'input': {0: 'batch'}, 'output': {0: 'batch'}},
    )
    print(f'  ONNX 已导出: {path} ({os.path.getsize(path) / 1024:.1f} KB)')


# ──────────────────────────────────────────────────
# TFLite 转换（onnx2tf）
# ──────────────────────────────────────────────────
def convert_to_tflite(onnx_path, output_dir):
    """调用 onnx2tf 将 ONNX 转为 TFLite。需要 pip install onnx2tf。"""
    try:
        import onnx2tf
    except ImportError:
        print('  [跳过] onnx2tf 未安装，无法转换 TFLite。')
        print('  安装: pip install onnx2tf tensorflow')
        print(f'  手动转换: onnx2tf -i {onnx_path} -o {output_dir}')
        return None

    tflite_dir = os.path.join(output_dir, 'tflite')
    os.makedirs(tflite_dir, exist_ok=True)
    onnx2tf.convert(
        input_onnx_file_path=onnx_path,
        output_folder_path=tflite_dir,
        not_use_onnxsim=True,
        copy_onnx_input_output_names_to_tflite=True,
    )
    tflite_path = os.path.join(tflite_dir, 'value_net_float32.tflite')
    if os.path.exists(tflite_path):
        print(f'  TFLite 已导出: {tflite_path} ({os.path.getsize(tflite_path) / 1024:.1f} KB)')
    return tflite_path


# ──────────────────────────────────────────────────
# 主入口
# ──────────────────────────────────────────────────
def main():
    parser = argparse.ArgumentParser(description='价值网络离线训练（Phase B）')
    parser.add_argument('--data', type=str, help='单个 CSV 文件路径')
    parser.add_argument('--data-dir', type=str, help='CSV 目录（合并所有 .csv）')
    parser.add_argument('--epochs', type=int, default=20, help='训练轮数（默认 20）')
    parser.add_argument('--batch', type=int, default=4096, help='批次大小（默认 4096）')
    parser.add_argument('--lr', type=float, default=1e-3, help='初始学习率（默认 1e-3）')
    parser.add_argument('--val-ratio', type=float, default=0.1, help='验证集比例（默认 0.1）')
    parser.add_argument('--output-dir', type=str, default=None, help='输出目录（默认 data 同级 ml_output/）')
    parser.add_argument('--skip-tflite', action='store_true', help='跳过 TFLite 转换')
    parser.add_argument('--input-dim', type=int, default=None,
                        help=f'输入特征维度（默认自动检测，v2 数据为 {DEFAULT_INPUT_DIM}）')
    parser.add_argument('--allow-pre-fix', action='store_true',
                        help='允许缺少 rule_hash 的旧 CSV 批次（仅 baseline；默认拒绝）')
    args = parser.parse_args()

    # 确定数据文件
    if args.data:
        csv_paths = [args.data]
    elif args.data_dir:
        csv_paths = sorted(glob.glob(os.path.join(args.data_dir, '*.csv')))
    else:
        parser.error('请指定 --data 或 --data-dir')

    if not csv_paths:
        print('错误：未找到 CSV 文件')
        sys.exit(1)

    # 引擎规则指纹闸（ADR-184 P0）：CSV 批的 self_play_manifest.json 必须带 rule_hash。
    import json as _json
    manifest_dir = args.data_dir if args.data_dir else os.path.dirname(os.path.abspath(args.data))
    manifest_path = os.path.join(manifest_dir, 'self_play_manifest.json')
    if os.path.exists(manifest_path):
        with open(manifest_path, encoding='utf-8') as f:
            _m = _json.load(f)
        rule_hash = str(_m.get('rule_hash', '') or '')
        if not rule_hash and not args.allow_pre_fix:
            sys.exit('self_play_manifest.json 缺少 rule_hash（旧批，无法证明与当前引擎同源）；'
                     '新引擎请重生成；仅 baseline 加 --allow-pre-fix。')
        print(f'引擎规则指纹: {rule_hash or "pre-fix"}（manifest {manifest_path}）')
    else:
        if not args.allow_pre_fix:
            sys.exit(f'未找到 {manifest_path}，无法校验引擎规则指纹；'
                     '新数据请放到带 self_play_manifest.json 的目录；仅 baseline 加 --allow-pre-fix。')
        print(f'警告：未找到 {manifest_path}，按 --allow-pre-fix 作为 pre-fix baseline 使用')

    # 确定输入维度：显式指定 > 自动检测
    if args.input_dim is not None:
        input_dim = args.input_dim
        print(f'输入维度: {input_dim}（命令行指定）')
    else:
        input_dim = detect_input_dim(csv_paths[0])
        print(f'输入维度: {input_dim}（自动检测）')

    # 确定输出目录
    if args.output_dir:
        out_dir = args.output_dir
    else:
        base = os.path.dirname(os.path.abspath(csv_paths[0]))
        out_dir = os.path.join(base, 'ml_output')
    os.makedirs(out_dir, exist_ok=True)

    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    print(f'设备: {device}')
    print(f'数据文件: {len(csv_paths)} 个')
    print(f'超参: epochs={args.epochs}, batch={args.batch}, lr={args.lr}')
    print()

    # 1. 加载数据
    print('[1/4] 加载数据...')
    t0 = time.time()
    X, y, g = load_csv_chunked(csv_paths, input_dim=input_dim)
    print(f'  耗时: {time.time() - t0:.1f}s  形状: X={X.shape}, y={y.shape}')
    print(f'  标签分布: mean={y.mean():.4f}  std={y.std():.4f}  '
          f'min={y.min():.4f}  max={y.max():.4f}')
    print()

    # 2. 划分数据
    print('[2/4] 划分训练/验证集（按 game_index）...')
    X_train, y_train, X_val, y_val = split_by_game(X, y, g, val_ratio=args.val_ratio)
    del X, y, g  # 释放内存
    print()

    # 3. 构建 DataLoader + 训练
    print('[3/4] 训练...')
    train_ds = TensorDataset(torch.from_numpy(X_train), torch.from_numpy(y_train))
    val_ds = TensorDataset(torch.from_numpy(X_val), torch.from_numpy(y_val))
    train_loader = DataLoader(train_ds, batch_size=args.batch, shuffle=True,
                              num_workers=0, pin_memory=(device.type == 'cuda'))
    val_loader = DataLoader(val_ds, batch_size=args.batch * 2, shuffle=False,
                            num_workers=0, pin_memory=(device.type == 'cuda'))

    model = ValueNet(input_dim).to(device)
    param_count = sum(p.numel() for p in model.parameters())
    print(f'  模型参数: {param_count:,}')

    t0 = time.time()
    history = train(model, train_loader, val_loader, args.epochs, args.lr, device)
    print(f'  训练总耗时: {time.time() - t0:.1f}s')
    print()

    # 4. 导出
    print('[4/4] 导出模型...')
    model_cpu = model.cpu()
    model_cpu.eval()

    # 保存 PyTorch 权重（供后续继续训练）
    pt_path = os.path.join(out_dir, 'value_net.pt')
    torch.save(model_cpu.state_dict(), pt_path)
    print(f'  PyTorch 权重: {pt_path}')

    # 导出 ONNX
    onnx_path = os.path.join(out_dir, 'value_net.onnx')
    export_onnx(model_cpu, onnx_path, input_dim=input_dim)

    # 转 TFLite（可选遗留格式：新架构推理走 tract ONNX〔ADR-058 P3〕，
    # TFLite 仅历史兼容；失败不阻断交付——.venv-ml 的 ai_edge_litert 常缺 DLL）
    if not args.skip_tflite:
        try:
            convert_to_tflite(onnx_path, out_dir)
        except Exception as e:
            print(f'  [跳过] TFLite 转换失败（不影响交付：推理消费 ONNX）: {type(e).__name__}: {e}')
    else:
        print('  [跳过] TFLite 转换')

    print()
    print('完成。')


if __name__ == '__main__':
    main()
