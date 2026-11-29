"""CSV 数据加载（7c 产出的训练数据）。

实际实现效果：
- [TurnRecordDataset]：torch Dataset，读取 7c TurnRecorder 导出的 CSV
- [load_and_split]：按 game_index 分割训练/验证集（避免同局样本跨集数据泄露）
- [generate_mock_csv]：生成合成 CSV 用于验证训练流程（不依赖真实自对弈数据）

CSV 格式（由 7c turn_recorder.dart 的 toCsv 产出）：
    表头：game_index,turn,side_idx,winner_idx,end_reason,label,chosen_skill,f0,f1,...,f311
    每行：6 元数据列 + chosen_skill + 312 特征列 = 319 列
    （阶段 A 2026-07-31：新增 chosen_skill 列；特征维度 234 → 298 → 312，与 kTotalDimension 对齐；
     2026-08-07 修正：文档此前误记为 298/305 列，实测表头末列为 f311）

设计决策：
- 训练/验证分割按 game_index 而非随机分割：
  原因是同一局的样本是相关的（HP 变化趋势、胜负已定），
  随机分割会导致验证集包含训练集同局的不同回合，造成数据泄露，
  使验证 loss 虚低，无法反映模型对未见对局的泛化能力。
- 特征列定位：通过表头查找 f0~f{N-1} 的列索引，而非硬编码位置，
  以适应未来维度扩展（如 7d+ 增加 Hidden 部分维度）。
- end_reason 作为元数据保留但不作为特征（标签已含其信息）。

前置条件（关键！）：
  实际训练前必须确认战斗引擎无 bug（伤害计算/状态处理/胜负判定）。
  若引擎存在 bug，则每回合的 HP 差异信号（标签）是错误的，
  训练出的估值网络会学到错误规律（GIGO）。

分层：Python 工具层，依赖 torch + pandas + numpy。
"""

import logging
from typing import Tuple

import numpy as np
import pandas as pd
import torch
from torch.utils.data import Dataset

from model import INPUT_DIM

logger = logging.getLogger(__name__)

# CSV 元数据列名（与 turn_recorder.dart 的表头一致）
META_COLUMNS = ['game_index', 'turn', 'side_idx', 'winner_idx', 'end_reason', 'label']

# 特征列前缀（f0, f1, ..., f{N-1}）
FEATURE_PREFIX = 'f'


class TurnRecordDataset(Dataset):
    """回合级训练样本 Dataset。

    读取 CSV 后，特征存为 float32 Tensor，标签存为 float32 Tensor。
    元数据保留用于调试与分析，不参与训练。
    """

    def __init__(self, features: np.ndarray, labels: np.ndarray,
                 metadata: pd.DataFrame = None):
        """构造函数。

        参数：
            features: shape (N, 312) 的特征数组
            labels: shape (N,) 的标签数组（0.0~1.0）
            metadata: 元数据 DataFrame（可选，仅用于调试）
        """
        self.features = torch.from_numpy(features).float()
        self.labels = torch.from_numpy(labels).float()
        self.metadata = metadata

    def __len__(self) -> int:
        return len(self.labels)

    def __getitem__(self, idx: int) -> Tuple[torch.Tensor, torch.Tensor]:
        return self.features[idx], self.labels[idx]


def _find_feature_columns(columns: list) -> list:
    """从表头中定位特征列索引（f0, f1, ..., f{N-1}）。

    自适应维度：不假设固定 312 列，按实际表头解析，
    以支持未来维度扩展。
    """
    feat_indices = []
    for i, col in enumerate(columns):
        if col.startswith(FEATURE_PREFIX):
            # 提取数字部分，确保是 f0/f1/... 格式
            suffix = col[len(FEATURE_PREFIX):]
            if suffix.isdigit():
                feat_indices.append(i)
    return feat_indices


def load_csv(path: str,
             expected_dim: int = None) -> Tuple[np.ndarray, np.ndarray, pd.DataFrame]:
    """加载单个 CSV 文件。

    返回 (features, labels, metadata)。
    features shape (N, D)，D 由 CSV 表头实际解析得出；labels shape (N,)。

    维度策略（2026-08-07 调整）：
      此前此处对 INPUT_DIM 做硬校验并直接 raise，导致常量一旦滞后于
      state_encoder.dart 就完全无法加载数据（298 vs 实际 312 即为此情况）。
      现改为「以 CSV 实际表头为准」：
        - expected_dim 显式传入时才强校验（供训练脚本锁定维度用）
        - 否则仅在与 INPUT_DIM 不符时告警，不阻断加载

    参数：
        path: CSV 路径
        expected_dim: 期望特征维度；None 表示自适应
    """
    df = pd.read_csv(path)
    columns = list(df.columns)

    # 定位特征列
    feat_indices = _find_feature_columns(columns)
    actual_dim = len(feat_indices)
    if actual_dim == 0:
        raise ValueError(
            f'未在 CSV 表头中找到任何 f<数字> 特征列。CSV 表头：{columns}。'
            f'请确认该文件由 TurnRecorder.toCsv 导出。'
        )
    if expected_dim is not None and actual_dim != expected_dim:
        raise ValueError(
            f'特征列数不匹配：期望 {expected_dim}，实际 {actual_dim}（文件 {path}）。'
            f'若为历史数据，请用 --input-dim 指定对应维度。'
        )
    if expected_dim is None and actual_dim != INPUT_DIM:
        logger.warning(
            f'特征维度 {actual_dim} 与 model.INPUT_DIM({INPUT_DIM}) 不一致，'
            f'以 CSV 实际维度为准（文件 {path}）。'
            f'若非预期，请核对 state_encoder.dart 的 kTotalDimension。'
        )

    features = df.iloc[:, feat_indices].values.astype(np.float32)
    labels = df['label'].values.astype(np.float32)

    # 元数据保留（调试用）
    meta_cols = [c for c in META_COLUMNS if c in columns]
    metadata = df[meta_cols].copy()

    logger.info(f'加载 CSV: {path}, 样本数={len(labels)}, 特征维度={features.shape[1]}')
    return features, labels, metadata


def load_and_split(csv_paths: list, val_ratio: float = 0.2,
                   random_seed: int = 42) -> Tuple[TurnRecordDataset, TurnRecordDataset]:
    """加载多个 CSV 并按 game_index 分割训练/验证集。

    关键设计：按 game_index 分组分割，而非随机按行分割。
    原因：同一局的样本相关（HP 趋势、胜负已定），随机分割会导致数据泄露，
    验证 loss 虚低，无法反映对未见对局的泛化能力。

    参数：
        csv_paths: CSV 文件路径列表
        val_ratio: 验证集占比（按局数计算）
        random_seed: 随机种子（控制分割可复现）

    返回 (train_dataset, val_dataset)。
    """
    rng = np.random.RandomState(random_seed)

    # 合并所有 CSV。
    # 以第一个文件的实际维度为基准锁定，后续文件强校验，
    # 避免混入不同编码器版本的数据后在 concatenate 处抛出难以定位的错误。
    all_features = []
    all_labels = []
    all_meta = []
    locked_dim = None
    for path in csv_paths:
        feats, labels, meta = load_csv(path, expected_dim=locked_dim)
        if locked_dim is None:
            locked_dim = feats.shape[1]
        all_features.append(feats)
        all_labels.append(labels)
        all_meta.append(meta)

    features = np.concatenate(all_features, axis=0)
    labels = np.concatenate(all_labels, axis=0)
    metadata = pd.concat(all_meta, ignore_index=True)

    # 按 game_index 分组
    unique_games = metadata['game_index'].unique()
    rng.shuffle(unique_games)
    val_count = int(len(unique_games) * val_ratio)
    val_games = set(unique_games[:val_count].tolist())

    # 标记每个样本属于训练还是验证
    is_val = metadata['game_index'].isin(val_games).values

    train_features = features[~is_val]
    train_labels = labels[~is_val]
    val_features = features[is_val]
    val_labels = labels[is_val]

    train_meta = metadata[~is_val].reset_index(drop=True)
    val_meta = metadata[is_val].reset_index(drop=True)

    logger.info(
        f'分割完成: 训练 {len(train_labels)} 样本 ({len(unique_games) - val_count} 局), '
        f'验证 {len(val_labels)} 样本 ({val_count} 局)'
    )

    train_ds = TurnRecordDataset(train_features, train_labels, train_meta)
    val_ds = TurnRecordDataset(val_features, val_labels, val_meta)
    return train_ds, val_ds


def generate_mock_csv(path: str, num_games: int = 20, turns_per_game: int = 30,
                      seed: int = 42) -> str:
    """生成合成 CSV 数据，用于验证训练流程（不依赖真实自对弈数据）。

    合成数据标签规则（模拟 7c 的标签设计）：
    - 80% 样本：label = 0.5 + 0.3 * (f0 - 0.5)（与第一个特征线性相关，便于验证模型能学到规律）
    - 20% 样本：label = random（噪声，验证模型不会过拟合纯噪声）

    用法：python train_value_network.py --generate-mock --mock-path data/mock.csv

    注意：mock 数据仅用于验证代码流程，不代表真实战斗规律。
    实际训练必须用 7c TurnRecorder 导出的真实自对弈数据。
    """
    rng = np.random.RandomState(seed)
    rows = []
    for game_idx in range(num_games):
        winner = rng.randint(0, 2)
        for turn in range(1, turns_per_game + 1):
            for side_idx in range(2):
                # 随机生成 INPUT_DIM 维特征（当前 312）
                feats = rng.uniform(-1, 1, size=INPUT_DIM).astype(np.float32)
                # 标签：80% 与 f0 相关，20% 纯随机
                if rng.random() < 0.8:
                    label = float(np.clip(0.5 + 0.3 * (feats[0] - 0.5), 0, 1))
                else:
                    label = float(rng.uniform(0, 1))
                rows.append((game_idx, turn, side_idx, winner, 'lives_depleted', label, *feats))

    df = pd.DataFrame(rows, columns=META_COLUMNS + [f'{FEATURE_PREFIX}{i}' for i in range(INPUT_DIM)])
    df.to_csv(path, index=False)
    logger.info(f'生成 mock CSV: {path}, 样本数={len(df)}, 局数={num_games}')
    return path
