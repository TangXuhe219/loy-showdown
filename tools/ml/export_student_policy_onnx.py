"""导出 TeacherStudent 的 policy 头为单文件 ONNX（ADR-242 方案 A · 根层先验）。

实际实现效果：
- 从 train_teacher_student.py 产出的 student.pt（TeacherStudent state_dict）加载权重，
  只保留 trunk + policy_head，输出 = **61 槽原始 logits**（不做 softmax——
  softmax 由消费方在「裁剪后候选」内执行，掩码即训练分布语义，L1-019）。
- 导出契约对齐 battle-ai TractPolicyNetClient（core/battle-ai/src/value_network/
  policy_net_client.rs）：单文件 ONNX（内联权重，无 .onnx.data 外挂）、opset 18、
  输入名 features float32[N, input_dim] 动态 batch、输出名 policy_logits
  float32[N, slot_count]。
- 导出后用 onnxruntime 与 torch 前向对拍（同随机输入，最大绝对误差 < 1e-5），
  并断言落盘目录里没有 .data 外挂文件（tract 单文件加载红线）。
- sidecar `<output>.model_card.json` 除常规指纹外，**固化 teacher 批裁剪配置
  （max_actions / gather_threshold）**：运行时（self-play --policy-prune-*）缺省
  从此读取并与显式传参做等值断言——掩码即训练分布，运行时静默改参 = 静默换分布
  （ADR-242 §4.4 运行时单源）。
- `--mask-policy all_legal`（ADR-505 风格轨迹 student）：训练候选 = 全合法动作
  （非 ActionPruner 裁剪）时跳过裁剪配置读取，sidecar 记 `mask_policy="all_legal"`
  与 `teacher_prune=null`；消费方必须按全合法动作槽位掩码（不得套用裁剪配方）。
- value/advantage 头不导出（本导出只服务 policy 先验实验）。

用法：
    python tools/ml/export_student_policy_onnx.py \
        --model tools/ml/models/teacher_student_v3_3008_3648658ca_20261031/student.pt \
        --output tools/ml/models/teacher_student_v3_3008_3648658ca_20261031/policy_net.onnx \
        --train-manifest tools/ml/training_data/adr184_v3_teacher1000_20261029/teacher_batch_manifest.json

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

logger = logging.getLogger('export_student_policy_onnx')

ONNX_OPSET = 18


class PolicyHeadInference(torch.nn.Module):
    """trunk + policy_head 的推理包装（导出专用）。

    TeacherStudent.forward 返回三元组；本包装直接走子模块，输出 (N, S) logits。
    不含 softmax：候选内 softmax 是消费方职责（掩码语义，见模块头）。
    """

    def __init__(self, model: TeacherStudent):
        super().__init__()
        self.trunk = model.trunk
        self.policy_head = model.policy_head

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.policy_head(self.trunk(x))


def load_teacher_prune_config(train_manifest: str) -> dict:
    """读 teacher 批 manifest 的裁剪配置（ActionPruner 复现配方，ADR-242 §2）。

    teacher 候选 = ActionPruner::new(max_actions, gather_threshold).prune_one_side；
  v3 批实测 (64, 8.0)，R1-R3 生效后候选 ~7。缺字段即报错（不猜，L1-019）。
    """
    cfg = json.loads(Path(train_manifest).read_text(encoding='utf-8')).get('config', {})
    max_actions = cfg.get('max_actions')
    gather = cfg.get('gather_threshold')
    if max_actions is None or gather is None:
        raise SystemExit(
            f'teacher manifest 缺裁剪配置 config.max_actions/gather_threshold: {train_manifest}'
        )
    return {'max_actions': int(max_actions), 'gather_threshold': float(gather)}


def export(model_path: str, output_path: str) -> int:
    ckpt = torch.load(model_path, map_location='cpu', weights_only=True)
    if 'policy_head.weight' not in ckpt:
        raise SystemExit(f'不是 TeacherStudent 完整 state_dict（缺 policy_head）: {model_path}')
    input_dim = ckpt['trunk.0.weight'].shape[1]
    slot_count = ckpt['policy_head.weight'].shape[0]
    model = TeacherStudent(input_dim, slot_count)
    missing, unexpected = model.load_state_dict(ckpt, strict=False)
    missing = [k for k in missing if not k.startswith('adv_head.')]
    if missing or unexpected:
        raise SystemExit(f'state_dict 不匹配: missing={missing} unexpected={unexpected}')
    model.eval()

    wrapper = PolicyHeadInference(model).eval()
    dummy = torch.randn(1, input_dim)
    torch.onnx.export(
        wrapper,
        dummy,
        output_path,
        export_params=True,
        opset_version=ONNX_OPSET,
        do_constant_folding=True,
        dynamo=False,  # 与 export_student_value_onnx.py 同款 legacy tracer：单文件稳定
        input_names=['features'],
        output_names=['policy_logits'],
        dynamic_axes={'features': {0: 'batch'}, 'policy_logits': {0: 'batch'}},
    )
    logger.info('ONNX 导出完成: %s (opset=%d, input_dim=%d, slots=%d)',
                output_path, ONNX_OPSET, input_dim, slot_count)

    sidecar = Path(output_path + '.data')
    if sidecar.exists():
        raise SystemExit(f'出现外挂权重文件 {sidecar}——tract 单文件契约不接受，需改导出')

    import onnxruntime as ort
    sess = ort.InferenceSession(output_path, providers=['CPUExecutionProvider'])
    test = np.random.randn(5, input_dim).astype(np.float32)
    with torch.no_grad():
        ref = wrapper(torch.from_numpy(test)).numpy()
    got = sess.run(None, {'features': test})[0]
    if got.shape != (5, slot_count):
        raise SystemExit(f'输出形状 {got.shape} != ({5}, {slot_count})')
    diff = float(np.max(np.abs(ref - got)))
    if diff >= 1e-5:
        raise SystemExit(f'对拍失败: max_diff={diff:.2e} (>= 1e-5)')
    logger.info('对拍通过: max_diff=%.2e (< 1e-5)', diff)
    return slot_count


def write_model_card(model_path: str, output_path: str, slot_count: int,
                     prune, train_manifest: str, allow_pre_fix: bool,
                     mask_policy: str = 'teacher_prune') -> None:
    """写 sidecar：常规指纹 + teacher 批裁剪配置（运行时单源，ADR-242 §4.4）。"""
    metrics_path = Path(model_path).parent / 'metrics.json'
    metrics = json.loads(metrics_path.read_text(encoding='utf-8')) if metrics_path.exists() else {}
    engine_rule_hash = str(metrics.get('engine_rule_hash', '') or '')
    if not engine_rule_hash and not allow_pre_fix:
        raise SystemExit(
            'metrics.json 缺少 engine_rule_hash（pre-fix 模型）；新引擎模型请重训后再导出。'
            '如仅作 baseline 对照，加 --allow-pre-fix。'
        )
    card = {
        'schema_version': 'policy_net_model_card/v1',
        'model': Path(output_path).name,
        'source_model': str(model_path),
        'train_manifest': str(train_manifest),
        'input_dim': metrics.get('input_dim'),
        'slot_count': slot_count,
        'encoder_version': metrics.get('encoder_version', 'unknown'),
        'engine_rule_hash': engine_rule_hash or 'pre-fix',
        'data': metrics.get('data'),
        'policy_target_field': metrics.get('policy_target_field', 'policy_target'),
        'features_field': metrics.get('features_field', 'features'),
        'features_mode': ('observed' if metrics.get('features_field') == 'features_observed'
                          else 'omniscient'),
        # 掩码配方（ADR-242 §2）：teacher candidates = ActionPruner(max_actions,
        # gather_threshold).prune_one_side —— build_raw 无 R4/forced_rows。
        # 运行时 --policy-prune-* 缺省读此、显式传参须与此相等（防静默换分布）。
        'teacher_prune': prune,
        'mask_policy': mask_policy,
        'role': 'policy_head_logits_root_prior',
    }
    sidecar = Path(output_path).with_suffix('.model_card.json')
    sidecar.write_text(json.dumps(card, ensure_ascii=False, indent=2), encoding='utf-8')
    logger.info('sidecar 落盘：%s（engine_rule=%s, mask_policy=%s, prune=%s）',
                sidecar, card['engine_rule_hash'], mask_policy, prune)


def main():
    logging.basicConfig(level=logging.INFO, format='[export_student_policy_onnx] %(message)s')
    ap = argparse.ArgumentParser(description='TeacherStudent policy 头 → 单文件 ONNX（logits）')
    ap.add_argument('--model', required=True, help='student.pt 路径')
    ap.add_argument('--output', required=True, help='输出 .onnx 路径')
    ap.add_argument('--train-manifest', required=True,
                    help='teacher 批 teacher_batch_manifest.json（读裁剪配置，ADR-242 §4.4）')
    ap.add_argument('--allow-pre-fix', action='store_true',
                    help='允许没有 engine_rule_hash 的 pre-fix 模型（仅 baseline；默认拒绝）')
    ap.add_argument('--mask-policy', choices=['teacher_prune', 'all_legal'],
                    default='teacher_prune',
                    help='候选掩码语义：teacher_prune=ActionPruner 裁剪候选（缺省，ADR-242）；'
                         'all_legal=全合法动作（ADR-505 风格轨迹 student，sidecar 记 mask_policy）')
    args = ap.parse_args()
    prune = (load_teacher_prune_config(args.train_manifest)
             if args.mask_policy == 'teacher_prune' else None)
    slot_count = export(args.model, args.output)
    write_model_card(args.model, args.output, slot_count, prune,
                     args.train_manifest, args.allow_pre_fix, args.mask_policy)


if __name__ == '__main__':
    main()
