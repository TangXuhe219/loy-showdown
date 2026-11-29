"""ONNX 模型导出脚本（7d 阶段 A MVP）。

实际实现效果：
- 加载训练好的 PyTorch 模型（.pt）
- 包装 Sigmoid（使 ONNX 模型直接输出概率 [0,1]）
- 导出为 ONNX 格式（供 Dart FFI / FastAPI 服务加载）
- 验证 ONNX 输出与 PyTorch 一致（数值误差 < 1e-5）

用法：
    # 从已训练的 .pt 导出
    python tools/ml/export_onnx.py --model models/value_net_v1.pt --output models/value_net_v1.onnx

    # 训练时自动调用（train_value_network.py 训练完成后自动导出）

设计决策：
- 导出时包装 Sigmoid：训练模型 forward 输出 logits（配合 BCEWithLogitsLoss），
  但推理时需要概率值。导出 ONNX 时通过 _InferenceWrapper 接上 Sigmoid，
  使 Dart/服务端调用时直接得到概率，无需额外处理。
- ONNX opset 14：兼容 onnxruntime 1.15+，支持动态 batch。
- 动态 batch 维度：导出时用 dynamic_axes，支持单样本和批量推理。

前置条件（关键！）：
  实际训练前必须确认战斗引擎无 bug（伤害计算/状态处理/胜负判定）。
  若引擎存在 bug，标签信号错误，导出的 ONNX 模型也会学到错误规律。

分层：Python 工具层，依赖 torch + onnx + onnxruntime + 本目录 model。
"""

import argparse
import logging
import os
import sys
from pathlib import Path

import numpy as np
import torch

# 确保能 import 同级模块
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from model import INPUT_DIM, ValueNetwork, build_inference_model

logger = logging.getLogger('export_onnx')

# ONNX opset 版本（18 为 torch 2.13 最低支持版本，兼容 onnxruntime 1.15+）
ONNX_OPSET = 18


def export_to_onnx(model: ValueNetwork, output_path: str,
                   input_dim: int = INPUT_DIM, opset: int = ONNX_OPSET) -> str:
    """导出 ValueNetwork 为 ONNX（含 Sigmoid，直接输出概率）。

    参数：
        model: 训练好的 ValueNetwork（forward 输出 logits）
        output_path: ONNX 文件输出路径
        input_dim: 输入维度（默认 312）
        opset: ONNX opset 版本

    返回 output_path。

    导出的 ONNX 模型：
    - 输入：float32[N, 312]，N 为动态 batch
    - 输出：float32[N]，Sigmoid 后的胜率 [0,1]
    """
    # 包装 Sigmoid（推理用）
    inference_model = build_inference_model(model)
    inference_model.eval()

    # 构造 dummy 输入（用于追踪计算图）
    dummy_input = torch.randn(1, input_dim)

    # 导出
    torch.onnx.export(
        inference_model,
        dummy_input,
        output_path,
        export_params=True,
        opset_version=opset,
        do_constant_folding=True,
        input_names=['features'],
        output_names=['winrate'],
        dynamic_axes={
            'features': {0: 'batch'},
            'winrate': {0: 'batch'},
        },
    )

    logger.info(f'ONNX 导出完成: {output_path} (opset={opset}, input_dim={input_dim})')

    # 验证导出的 ONNX 与 PyTorch 输出一致
    _verify_onnx(model, output_path, input_dim)

    return output_path


def _verify_onnx(model: ValueNetwork, onnx_path: str, input_dim: int):
    """验证 ONNX 模型输出与 PyTorch 一致（数值误差 < 1e-5）。"""
    try:
        import onnxruntime as ort
    except ImportError:
        logger.warning('onnxruntime 未安装，跳过 ONNX 验证')
        return

    # 加载 ONNX 模型
    sess = ort.InferenceSession(onnx_path, providers=['CPUExecutionProvider'])
    input_name = sess.get_inputs()[0].name

    # 用随机输入验证
    test_input = np.random.randn(5, input_dim).astype(np.float32)

    # PyTorch 输出（predict_proba 返回 (N,)，flatten 确保一维）
    model.eval()
    with torch.no_grad():
        torch_output = model.predict_proba(torch.from_numpy(test_input)).numpy().flatten()

    # ONNX 输出（_InferenceWrapper 输出 (N, 1)，flatten 确保一维）
    onnx_output = sess.run(None, {input_name: test_input})[0].flatten()

    # 比较数值误差
    max_diff = np.max(np.abs(torch_output - onnx_output))
    if max_diff < 1e-5:
        logger.info(f'ONNX 验证通过: 最大数值误差={max_diff:.2e} (< 1e-5)')
    else:
        logger.warning(f'ONNX 验证警告: 最大数值误差={max_diff:.2e} (>= 1e-5)，请检查导出配置')


def main():
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(name)s: %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    parser = argparse.ArgumentParser(description='导出 PyTorch 模型为 ONNX')
    parser.add_argument(
        '--model', required=True,
        help='PyTorch 模型路径（.pt，ValueNetwork state_dict）',
    )
    parser.add_argument(
        '--output', default=None,
        help='ONNX 输出路径（默认: 与 .pt 同名但 .onnx 后缀）',
    )
    parser.add_argument('--input-dim', type=int, default=INPUT_DIM)

    args = parser.parse_args()

    # 加载 PyTorch 模型
    model = ValueNetwork(input_dim=args.input_dim)
    model.load_state_dict(torch.load(args.model, map_location='cpu'))
    logger.info(f'加载模型: {args.model}')

    # 确定输出路径
    if args.output is None:
        output = Path(args.model).with_suffix('.onnx')
    else:
        output = args.output

    export_to_onnx(model, str(output), input_dim=args.input_dim)


if __name__ == '__main__':
    main()
