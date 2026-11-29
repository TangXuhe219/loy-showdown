"""MLP 估值网络训练脚本（7d 阶段 A MVP 主入口）。

实际实现效果：
- 加载 7c TurnRecorder 导出的 CSV（或生成 mock 数据验证流程）
- 按 game_index 分割训练/验证集（避免同局样本跨集数据泄露）
- 训练 ValueNetwork（312→256→128→64→1，BCEWithLogitsLoss + Adam）
- 早停（验证 loss 不再下降）
- 保存 PyTorch 模型（.pt）并自动导出 ONNX（.onnx）

训练参数（与设计文档 §4.5 对齐）：
- Loss：BCEWithLogitsLoss（数值稳定的 BCE）
- Optimizer：Adam，lr=1e-3
- Batch size：256
- Epochs：早停，patience=5

用法：
    # 1. Mock 数据验证流程（不依赖真实自对弈数据）
    python tools/ml/train_value_network.py --generate-mock --dry-run

    # 2. 实际训练（需先确认引擎无 bug，并用 7c 导出的真实 CSV）
    python tools/ml/train_value_network.py \\
        --data-paths tools/ml/data/batch_v0_001.csv tools/ml/data/batch_v0_002.csv \\
        --version v1 \\
        --epochs 50

前置条件（关键！）：
  实际训练前必须确认战斗引擎无 bug（伤害计算/状态处理/胜负判定）。
  若引擎存在 bug，则每回合的 HP 差异信号（标签）是错误的，
  训练出的估值网络会学到错误规律（GIGO）。
  本脚本无法检测引擎 bug，需人工验证后再用真实数据训练。

分层：Python 工具层，依赖 torch + pandas + numpy + 本目录 model/dataset。
"""

import argparse
import logging
import os
import sys
import time
from pathlib import Path

import torch
import torch.nn as nn
from torch.utils.data import DataLoader

# 确保能 import 同级模块（model.py / dataset.py / export_onnx.py）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from dataset import generate_mock_csv, load_and_split
from export_onnx import export_to_onnx
from model import INPUT_DIM, ValueNetwork

# ── 日志配置 ──────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(name)s: %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
)
logger = logging.getLogger('train')

# ── 常量配置 ──────────────────────────────────────────────────

# 默认数据目录
DATA_DIR = Path(__file__).parent / 'data'

# 默认模型输出目录
MODELS_DIR = Path(__file__).parent / 'models'

# 训练默认参数（与设计文档 §4.5 对齐）
DEFAULT_LR = 1e-3
DEFAULT_BATCH_SIZE = 256
DEFAULT_EPOCHS = 100
DEFAULT_PATIENCE = 5          # 早停耐心：验证 loss 连续 N 个 epoch 不下降则停止
DEFAULT_MIN_DELTA = 0.0001    # 最小改善幅度，低于此视为未改善
DEFAULT_VAL_RATIO = 0.2
DEFAULT_SEED = 42


def train(
    csv_paths: list,
    output_dir: Path,
    version: str = 'v0',
    epochs: int = DEFAULT_EPOCHS,
    batch_size: int = DEFAULT_BATCH_SIZE,
    lr: float = DEFAULT_LR,
    patience: int = DEFAULT_PATIENCE,
    min_delta: float = DEFAULT_MIN_DELTA,
    val_ratio: float = DEFAULT_VAL_RATIO,
    seed: int = DEFAULT_SEED,
    device_str: str = None,
) -> str:
    """训练 ValueNetwork 并保存模型。

    返回保存的 PyTorch 模型路径（.pt）。
    训练完成后自动导出 ONNX（同目录，.onnx 后缀）。
    """
    start_time = time.time()

    # 1. 设备选择
    if device_str is None:
        device_str = 'cuda' if torch.cuda.is_available() else 'cpu'
    device = torch.device(device_str)
    logger.info(f'设备: {device_str}')

    # 2. 设置随机种子（可复现）
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)

    # 3. 加载并分割数据
    logger.info(f'加载数据: {csv_paths}')
    train_ds, val_ds = load_and_split(csv_paths, val_ratio=val_ratio, random_seed=seed)
    train_loader = DataLoader(train_ds, batch_size=batch_size, shuffle=True)
    val_loader = DataLoader(val_ds, batch_size=batch_size, shuffle=False)
    logger.info(f'训练样本: {len(train_ds)}, 验证样本: {len(val_ds)}, batch_size={batch_size}')

    # 4. 构建模型
    model = ValueNetwork(input_dim=INPUT_DIM).to(device)
    criterion = nn.BCEWithLogitsLoss()
    optimizer = torch.optim.Adam(model.parameters(), lr=lr)

    param_count = sum(p.numel() for p in model.parameters() if p.requires_grad)
    logger.info(f'模型参数数: {param_count:,}')

    # 5. 训练循环（含早停）
    best_val_loss = float('inf')
    epochs_no_improve = 0
    best_model_path = output_dir / f'value_net_{version}.pt'

    for epoch in range(1, epochs + 1):
        # 训练阶段
        model.train()
        train_loss = 0.0
        train_count = 0
        for features, labels in train_loader:
            features, labels = features.to(device), labels.to(device)
            optimizer.zero_grad()
            logits = model(features)
            loss = criterion(logits, labels)
            loss.backward()
            optimizer.step()
            train_loss += loss.item() * len(labels)
            train_count += len(labels)
        train_loss /= train_count

        # 验证阶段
        model.eval()
        val_loss = 0.0
        val_count = 0
        with torch.no_grad():
            for features, labels in val_loader:
                features, labels = features.to(device), labels.to(device)
                logits = model(features)
                loss = criterion(logits, labels)
                val_loss += loss.item() * len(labels)
                val_count += len(labels)
        val_loss /= val_count

        logger.info(
            f'Epoch {epoch}/{epochs} - train_loss={train_loss:.6f}, val_loss={val_loss:.6f}'
        )

        # 早停检查
        if val_loss < best_val_loss - min_delta:
            best_val_loss = val_loss
            epochs_no_improve = 0
            # 保存最佳模型
            torch.save(model.state_dict(), best_model_path)
            logger.info(f'  → 验证 loss 改善，保存最佳模型到 {best_model_path}')
        else:
            epochs_no_improve += 1
            logger.info(f'  → 验证 loss 未改善 ({epochs_no_improve}/{patience})')
            if epochs_no_improve >= patience:
                logger.info(f'早停：验证 loss 连续 {patience} 个 epoch 未改善')
                break

    elapsed = time.time() - start_time
    logger.info(f'训练完成: 最佳验证 loss={best_val_loss:.6f}, 耗时={elapsed:.1f}s')

    # 6. 导出 ONNX
    onnx_path = output_dir / f'value_net_{version}.onnx'
    export_to_onnx(model, str(onnx_path), input_dim=INPUT_DIM)
    logger.info(f'ONNX 导出: {onnx_path}')

    return str(best_model_path)


def main():
    parser = argparse.ArgumentParser(
        description='MLP 估值网络训练（7d 阶段 A MVP）',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
前置条件（关键！）：
  实际训练前必须确认战斗引擎无 bug（伤害计算/状态处理/胜负判定）。
  若引擎存在 bug，标签信号错误，训练出的模型会学到错误规律（GIGO）。

示例：
  # Mock 数据验证流程
  python %(prog)s --generate-mock --dry-run

  # 实际训练
  python %(prog)s --data-paths data/batch_v0_001.csv --version v1
        """,
    )
    parser.add_argument(
        '--data-paths', nargs='+', default=None,
        help='训练 CSV 文件路径列表（7c TurnRecorder 导出）',
    )
    parser.add_argument(
        '--generate-mock', action='store_true',
        help='生成合成 CSV 数据验证训练流程（不依赖真实自对异数据）',
    )
    parser.add_argument(
        '--mock-path', default=str(DATA_DIR / 'mock.csv'),
        help=f'mock CSV 输出路径（默认: {DATA_DIR / "mock.csv"}）',
    )
    parser.add_argument(
        '--mock-games', type=int, default=20,
        help='mock 数据局数（默认: 20）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='快速验证模式：只训练 3 个 epoch，验证流程可跑通',
    )
    parser.add_argument(
        '--version', default='v0',
        help='模型版本标签（如 v0/v1/v2，影响输出文件名）',
    )
    parser.add_argument(
        '--output-dir', default=str(MODELS_DIR),
        help=f'模型输出目录（默认: {MODELS_DIR}）',
    )
    parser.add_argument('--epochs', type=int, default=DEFAULT_EPOCHS)
    parser.add_argument('--batch-size', type=int, default=DEFAULT_BATCH_SIZE)
    parser.add_argument('--lr', type=float, default=DEFAULT_LR)
    parser.add_argument('--patience', type=int, default=DEFAULT_PATIENCE)
    parser.add_argument('--val-ratio', type=float, default=DEFAULT_VAL_RATIO)
    parser.add_argument('--seed', type=int, default=DEFAULT_SEED)
    parser.add_argument('--device', default=None, help='设备（cuda/cpu，默认自动）')

    args = parser.parse_args()

    # 确定数据源
    if args.generate_mock:
        logger.info('=== Mock 数据验证模式 ===')
        logger.info('注意：mock 数据仅用于验证代码流程，不代表真实战斗规律')
        generate_mock_csv(args.mock_path, num_games=args.mock_games)
        csv_paths = [args.mock_path]
    elif args.data_paths:
        csv_paths = args.data_paths
        logger.info('=== 实际训练模式 ===')
        logger.info('⚠️  前置条件：需确认战斗引擎无 bug（伤害计算/状态处理/胜负判定）')
        logger.info('⚠️  若引擎有 bug，标签信号错误，模型会学到错误规律（GIGO）')
    else:
        parser.error('必须指定 --data-paths 或 --generate-mock 之一')

    # dry-run 模式覆盖参数
    epochs = 3 if args.dry_run else args.epochs
    if args.dry_run:
        logger.info(f'--dry-run 模式：epochs={epochs}（快速验证流程）')

    # 训练
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    model_path = train(
        csv_paths=csv_paths,
        output_dir=output_dir,
        version=args.version,
        epochs=epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        patience=args.patience,
        val_ratio=args.val_ratio,
        seed=args.seed,
        device_str=args.device,
    )

    logger.info(f'完成！模型路径: {model_path}')
    logger.info(f'下一步: 启动推理服务 → python tools/ml/value_net_server.py --model {model_path}')


if __name__ == '__main__':
    main()
