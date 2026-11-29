"""导出 TeacherStudent 的 value 头为单文件 ONNX（ValueNet 格子估值探针用）。

实际实现效果：
- 从 train_teacher_student.py 产出的 student.pt（TeacherStudent state_dict）加载权重，
  只保留 trunk + value_head，输出 = Sigmoid(value_logit) ∈ [0,1]（己方胜率）；
  与训练损失一致（loss_v = mse(sigmoid(v_logit), target)，logits 域经 Sigmoid 后回归）。
- 导出契约对齐 battle-ai TractValueNetClient（core/battle-ai/src/value_network/tract_inference.rs）：
  单文件 ONNX（内联权重，无 .onnx.data 外挂）、opset 18、输入名 features
  float32[N, input_dim] 动态 batch、输出名 winrate float32[N]（Sigmoid 后胜率）。
- 导出后用 onnxruntime 与 torch 前向对拍（同随机输入，最大绝对误差 < 1e-5），
  并断言落盘目录里没有 .data 外挂文件（tract 单文件加载红线）。
- policy/advantage 头不导出（ValueNet 臂只消费价值）。

用法：
    python tools/ml/export_student_value_onnx.py \
        --model tools/ml/training_data/probe_vn_20261021/student_vprobe_a/student.pt \
        --output tools/ml/training_data/probe_vn_20261021/student_vprobe_a/value_net.onnx

分层：Python 工具层，依赖 torch + onnxruntime + train_teacher_student.TeacherStudent。
"""

import argparse
import json
import logging
import os
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train_teacher_student import TeacherStudent  # noqa: E402

logger = logging.getLogger('export_student_value_onnx')

ONNX_OPSET = 18


class ValueHeadInference(torch.nn.Module):
    """trunk + value_head + Sigmoid 的推理包装（导出专用）。

    TeacherStudent.forward 返回三元组；本包装直接走子模块，输出 (N,) 胜率。
    """

    def __init__(self, model: TeacherStudent):
        super().__init__()
        self.trunk = model.trunk
        self.value_head = model.value_head

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return torch.sigmoid(self.value_head(self.trunk(x))).squeeze(-1)


def export(model_path: str, output_path: str) -> str:
    ckpt = torch.load(model_path, map_location='cpu', weights_only=True)
    if not any(k.startswith('trunk.') for k in ckpt):
        raise SystemExit(f'不是 TeacherStudent/CellValueNet state_dict: {model_path}')
    input_dim = ckpt['trunk.0.weight'].shape[1]
    # value-only ckpt（CellValueNet，ADR-175 P2-B）无 policy/adv 头：slot_count 退 1，
    # strict=False 只要求 trunk/value_head 齐全（导出包装只用这两个子模块）。
    slot_count = ckpt['policy_head.weight'].shape[0] if 'policy_head.weight' in ckpt else 1
    model = TeacherStudent(input_dim, slot_count)
    missing, unexpected = model.load_state_dict(ckpt, strict=False)
    missing = [k for k in missing if not (k.startswith('policy_head.') or k.startswith('adv_head.'))]
    if missing or unexpected:
        raise SystemExit(f'state_dict 不匹配: missing={missing} unexpected={unexpected}')
    model.eval()

    wrapper = ValueHeadInference(model).eval()
    dummy = torch.randn(1, input_dim)
    torch.onnx.export(
        wrapper,
        dummy,
        output_path,
        export_params=True,
        opset_version=ONNX_OPSET,
        do_constant_folding=True,
        dynamo=False,  # 与 export_onnx.py 同款 legacy tracer：dynamic_axes + 单文件稳定
        input_names=['features'],
        output_names=['winrate'],
        dynamic_axes={'features': {0: 'batch'}, 'winrate': {0: 'batch'}},
    )
    logger.info('ONNX 导出完成: %s (opset=%d, input_dim=%d)', output_path, ONNX_OPSET, input_dim)

    sidecar = Path(output_path + '.data')
    if sidecar.exists():
        raise SystemExit(f'出现外挂权重文件 {sidecar}——tract 单文件契约不接受，需改导出')

    import onnxruntime as ort
    sess = ort.InferenceSession(output_path, providers=['CPUExecutionProvider'])
    test = np.random.randn(7, input_dim).astype(np.float32)
    with torch.no_grad():
        ref = wrapper(torch.from_numpy(test)).numpy().flatten()
    got = sess.run(None, {'features': test})[0].flatten()
    diff = float(np.max(np.abs(ref - got)))
    if diff >= 1e-5:
        raise SystemExit(f'对拍失败: max_diff={diff:.2e} (>= 1e-5)')
    logger.info('对拍通过: max_diff=%.2e (< 1e-5) · output∈[%.4f, %.4f]', diff, got.min(), got.max())
    return output_path


def check_model_card(model_path: str, allow_pre_fix: bool) -> None:
    """导出前闸：metrics.json 必须带 engine_rule_hash（pre-fix 需显式放行）。"""
    metrics_path = Path(model_path).parent / 'metrics.json'
    metrics = json.loads(metrics_path.read_text(encoding='utf-8')) if metrics_path.exists() else {}
    if not str(metrics.get('engine_rule_hash', '') or '') and not allow_pre_fix:
        raise SystemExit(
            'metrics.json 缺少 engine_rule_hash（pre-fix 模型）；新引擎模型请重训后再导出。'
            '如仅作 baseline 对照，加 --allow-pre-fix。'
        )


def write_model_card(model_path: str, output_path: str, allow_pre_fix: bool) -> None:
    """写 ONNX sidecar（ADR-184 P0）：记录训练数据引擎规则指纹。

    旧模型的 metrics.json 没有 engine_rule_hash；默认拒绝导出，避免把 pre-fix
    价值网静默发布到新引擎。显式 baseline 导出加 --allow-pre-fix。
    """
    metrics_path = Path(model_path).parent / 'metrics.json'
    metrics = json.loads(metrics_path.read_text(encoding='utf-8')) if metrics_path.exists() else {}
    engine_rule_hash = str(metrics.get('engine_rule_hash', '') or '')
    if not engine_rule_hash and not allow_pre_fix:
        raise SystemExit(
            'metrics.json 缺少 engine_rule_hash（pre-fix 模型）；新引擎模型请重训后再导出。'
            '如仅作 baseline 对照，加 --allow-pre-fix。'
        )
    card = {
        'schema_version': 'value_net_model_card/v1',
        'model': Path(output_path).name,
        'source_model': str(model_path),
        'input_dim': metrics.get('input_dim'),
        'encoder_version': (metrics.get('encoder_version')
                            or metrics.get('harvest_manifest', {}).get('encoder_version', 'unknown')),
        'engine_rule_hash': engine_rule_hash or 'pre-fix',
        'data': metrics.get('data') or metrics.get('harvest_manifest', {}).get('batch_id'),
        'features_field': metrics.get('features_field', 'features'),
        'features_mode': ('observed' if metrics.get('features_field') == 'features_observed'
                          else 'omniscient'),
        'role': 'value_head_only',
    }
    sidecar = Path(output_path).with_suffix('.model_card.json')
    sidecar.write_text(json.dumps(card, ensure_ascii=False, indent=2), encoding='utf-8')
    logger.info('sidecar 落盘：%s（engine_rule=%s）', sidecar, card['engine_rule_hash'])


def main():
    logging.basicConfig(level=logging.INFO, format='[export_student_value_onnx] %(message)s')
    ap = argparse.ArgumentParser(description='TeacherStudent value 头 → 单文件 ONNX')
    ap.add_argument('--model', required=True, help='student.pt 路径')
    ap.add_argument('--output', required=True, help='输出 .onnx 路径')
    ap.add_argument('--allow-pre-fix', action='store_true',
                    help='允许没有 engine_rule_hash 的 pre-fix 模型（仅 baseline；默认拒绝）')
    args = ap.parse_args()
    # 先闸后导出：避免留下未带 engine_rule_hash 的 ONNX。
    check_model_card(args.model, args.allow_pre_fix)
    export(args.model, args.output)
    write_model_card(args.model, args.output, args.allow_pre_fix)


if __name__ == '__main__':
    main()
