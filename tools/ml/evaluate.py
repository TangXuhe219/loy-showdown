"""模型评估脚本（7d 阶段 A MVP）。

实际实现效果：
- 加载验证集 CSV（7c TurnRecorder 导出）
- 加载训练好的模型（PyTorch .pt 或 ONNX .onnx）
- 计算评估指标：AUC、准确率、BCE、MSE
- 支持对比两个模型（v(N) vs v(N-1)）在相同验证集上的指标差异

评估指标说明：
- AUC（ROC）：衡量排序能力（预测胜率与实际胜负的排序一致性），范围 [0, 1]，0.5 为随机
- 准确率：label > 0.5 视为胜利，预测 > 0.5 视为胜利，二分类准确率
- BCE（Binary Cross Entropy）：衡量校准能力（预测概率与真实标签的匹配度），越小越好
- MSE（均方误差）：连续标签的回归误差，越小越好

设计决策：
- 支持连续标签：7c 标签含 max_turns 平局的 0.5±HP差 连续值，
  AUC 和 MSE 直接用连续值计算，准确率需二值化（>0.5 → 胜）。
- 优先评估 ONNX 模型：与线上推理路径一致，反映真实服务效果。
- 对比模式：--model-a v1.onnx --model-b v0.onnx，输出两模型指标差异。

用法：
    # 单模型评估
    python tools/ml/evaluate.py --model models/value_net_v1.onnx --data data/batch_v0_001.csv

    # 对比两个模型
    python tools/ml/evaluate.py --model-a models/value_net_v1.onnx \\
        --model-b models/value_net_v0.onnx --data data/batch_v0_001.csv

前置条件（关键！）：
  评估结果反映训练数据质量。若引擎有 bug，评估指标会偏高（模型学到了 bug 规律），
  但实战表现会差。因此评估通过不代表模型可用，还需实战对弈验证。

分层：Python 工具层，依赖 torch + onnxruntime + sklearn + 本目录 model。
"""

import argparse
import logging
import os
import sys
from pathlib import Path

import numpy as np

# 确保能 import 同级模块
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# dataset.load_csv 依赖 pandas、model 依赖 torch——两者均为惰性导入：
# - 真实数据评估（evaluate_real_data.py）复用本模块时无 CSV/pandas；
# - .onnx 优先路径无需 torch（避免损坏/缺失 torch 的环境无法跑 onnx 评估）。
# 故不 import model（其顶层依赖 torch），INPUT_DIM 用本地常量承载。
#
# 同步契约（与 model.py INPUT_DIM / state_encoder.dart kTotalDimension 一致）：
# 维度 312（历史 229→230→234→298→312，任何一方修改必须三方同步并重训模型）。
INPUT_DIM = 312

logger = logging.getLogger('evaluate')


def load_predictor(model_path: str):
    """加载模型并返回预测函数。

    支持两种格式：
    - .onnx：用 onnxruntime 推理（优先，与线上一致）
    - .pt：用 PyTorch 推理

    返回 predict_fn(features: np.ndarray) -> np.ndarray（输出概率 [0,1]）。
    """
    if model_path.endswith('.onnx'):
        import onnxruntime as ort
        sess = ort.InferenceSession(model_path, providers=['CPUExecutionProvider'])
        input_name = sess.get_inputs()[0].name

        def predict_fn(features: np.ndarray) -> np.ndarray:
            return sess.run(None, {input_name: features.astype(np.float32)})[0]

        logger.info(f'加载 ONNX 模型: {model_path}')
        return predict_fn
    else:
        import torch
        from model import ValueNetwork

        model = ValueNetwork(input_dim=INPUT_DIM)
        model.load_state_dict(torch.load(model_path, map_location='cpu'))
        model.eval()

        def predict_fn(features: np.ndarray) -> np.ndarray:
            with torch.no_grad():
                # 先转 float32 再 torch.from_numpy（torch.Tensor 无 .astype，修复既有 bug）
                return model.predict_proba(
                    torch.from_numpy(features.astype(np.float32))
                ).numpy()

        logger.info(f'加载 PyTorch 模型: {model_path}')
        return predict_fn


def compute_metrics(predictions: np.ndarray, labels: np.ndarray) -> dict:
    """计算评估指标。

    参数：
        predictions: 预测胜率 [0,1]，shape (N,)
        labels: 真实标签 [0,1]，shape (N,)

    返回指标字典。
    """
    from sklearn.metrics import roc_auc_score, accuracy_score

    # 裁剪预测值避免 log(0)
    eps = 1e-7
    pred_clipped = np.clip(predictions, eps, 1 - eps)

    # AUC（支持连续标签）
    try:
        auc = roc_auc_score(labels, predictions)
    except ValueError:
        # 只有一类标签时 AUC 无定义
        auc = float('nan')

    # 准确率（二值化：> 0.5 → 胜）
    pred_binary = (predictions > 0.5).astype(int)
    label_binary = (labels > 0.5).astype(int)
    accuracy = accuracy_score(label_binary, pred_binary)

    # BCE（Binary Cross Entropy）
    bce = -np.mean(labels * np.log(pred_clipped) + (1 - labels) * np.log(1 - pred_clipped))

    # MSE（均方误差）
    mse = np.mean((predictions - labels) ** 2)

    return {
        'auc': float(auc),
        'accuracy': float(accuracy),
        'bce': float(bce),
        'mse': float(mse),
        'n_samples': len(labels),
    }


def evaluate_model(model_path: str, csv_paths: list) -> dict:
    """评估单个模型在数据集上的指标。"""
    # 惰性导入：避免模块顶层依赖 pandas（真实数据评估等无 CSV 场景可复用本模块）。
    from dataset import load_csv  # noqa: PLC0415

    # 加载数据
    all_features = []
    all_labels = []
    for path in csv_paths:
        feats, labels, _ = load_csv(path)
        all_features.append(feats)
        all_labels.append(labels)
    features = np.concatenate(all_features, axis=0)
    labels = np.concatenate(all_labels, axis=0)

    # 加载模型并预测
    predict_fn = load_predictor(model_path)
    predictions = predict_fn(features)

    # 确保形状一致
    predictions = predictions.flatten()

    return compute_metrics(predictions, labels)


def print_metrics(name: str, metrics: dict):
    """打印指标表格。"""
    print(f'\n=== {name} ===')
    print(f'  样本数: {metrics["n_samples"]}')
    print(f'  AUC:       {metrics["auc"]:.4f}  (0.5=随机, 1.0=完美排序)')
    print(f'  准确率:     {metrics["accuracy"]:.4f}  (二值化阈值 0.5)')
    print(f'  BCE:       {metrics["bce"]:.6f}  (越小越好)')
    print(f'  MSE:       {metrics["mse"]:.6f}  (越小越好)')


def main():
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(name)s: %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    parser = argparse.ArgumentParser(description='评估 MLP 估值网络模型')
    parser.add_argument(
        '--model', default=None,
        help='单模型评估：模型路径（.pt 或 .onnx）',
    )
    parser.add_argument(
        '--model-a', default=None,
        help='对比模式：模型 A 路径',
    )
    parser.add_argument(
        '--model-b', default=None,
        help='对比模式：模型 B 路径',
    )
    parser.add_argument(
        '--data', nargs='+', required=True,
        help='评估数据 CSV 路径列表',
    )

    args = parser.parse_args()

    if args.model:
        # 单模型评估
        metrics = evaluate_model(args.model, args.data)
        print_metrics(args.model, metrics)
    elif args.model_a and args.model_b:
        # 对比模式
        metrics_a = evaluate_model(args.model_a, args.data)
        metrics_b = evaluate_model(args.model_b, args.data)
        print_metrics(args.model_a, metrics_a)
        print_metrics(args.model_b, metrics_b)

        print(f'\n=== 差异（A - B）===')
        print(f'  AUC:    {metrics_a["auc"] - metrics_b["auc"]:+.4f}')
        print(f'  准确率:  {metrics_a["accuracy"] - metrics_b["accuracy"]:+.4f}')
        print(f'  BCE:    {metrics_a["bce"] - metrics_b["bce"]:+.6f}')
        print(f'  MSE:    {metrics_a["mse"] - metrics_b["mse"]:+.6f}')
    else:
        parser.error('必须指定 --model 或 (--model-a + --model-b)')


if __name__ == '__main__':
    main()
