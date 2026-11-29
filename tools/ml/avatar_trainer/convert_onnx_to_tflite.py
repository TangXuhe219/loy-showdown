#!/usr/bin/env python3
"""ONNX → TFLite 独立转换脚本（由 .venv-tf 解释器执行）。

背景（2026-08-09 修复）：
- 训练（PyTorch）在 .venv-ml（py311），TFLite 转换（TensorFlow/onnx2tf）在 .venv-tf（py312）
- onnx2tf 2.6.x 依赖 ai_edge_litert（py312 wheel），必须用 py312 解释器运行
- 训练脚本无法在同一解释器完成转换 → 拆分为独立脚本 + subprocess 调用

用法：
    python convert_onnx_to_tflite.py --onnx <model.onnx> --output <dir>

输出：{output}/embedding_model.tflite（48×48 灰度 → 128 维 embedding）
"""
import argparse
import os
import shutil
import sys


def main():
    parser = argparse.ArgumentParser(description='ONNX → TFLite 转换')
    parser.add_argument('--onnx', required=True, help='ONNX 模型路径')
    parser.add_argument('--output', required=True, help='输出目录（写 embedding_model.tflite）')
    args = parser.parse_args()

    if not os.path.exists(args.onnx):
        print(f'[ERROR] ONNX 不存在: {args.onnx}')
        sys.exit(1)

    try:
        import onnx2tf
    except ImportError as e:
        print(f'[ERROR] onnx2tf 导入失败: {e}')
        print('  请确认用 .venv-tf（Python 3.12）解释器运行本脚本')
        sys.exit(1)

    os.makedirs(args.output, exist_ok=True)
    tmp_dir = os.path.join(args.output, '_tflite_tmp')
    shutil.rmtree(tmp_dir, ignore_errors=True)
    os.makedirs(tmp_dir, exist_ok=True)

    print(f'[INFO] onnx2tf 转换: {args.onnx} → {tmp_dir}')
    try:
        onnx2tf.convert(
            input_onnx_file_path=args.onnx,
            output_folder_path=tmp_dir,
            copy_onnx_input_output_names_to_tflite=True,
        )
    except Exception as e:
        print(f'[ERROR] 转换失败: {e}')
        sys.exit(1)

    # onnx2tf 2.6.x 输出 embedding_model_float32.tflite（随输入名）；
    # 兼容旧版 model_float32.tflite 命名
    candidates = [
        os.path.join(tmp_dir, 'embedding_model_float32.tflite'),
        os.path.join(tmp_dir, 'model_float32.tflite'),
    ]
    produced = next((p for p in candidates if os.path.exists(p)), None)
    if not produced:
        print('[ERROR] 转换后未找到 TFLite 文件')
        sys.exit(1)

    target = os.path.join(args.output, 'embedding_model.tflite')
    shutil.copyfile(produced, target)
    shutil.rmtree(tmp_dir, ignore_errors=True)
    print(f'[INFO] TFLite 已生成: {target} ({os.path.getsize(target)} bytes)')


if __name__ == '__main__':
    main()