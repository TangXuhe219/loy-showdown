"""真实对局预测误差报告脚本（ADR-014 Phase 3 · 3a 阶段 1 门禁）。

背景：
- 真实对局数据（`/analytics/turns/export` 导出，uploaded_battle_turns 落库）
  在数据量少（< 数万回合）时**不合并训练**，仅作为独立验证集 / 校准集，
  输出「真实对局预测误差报告」识别 sim-to-real gap（规范：真实对局数据接入AI训练_实施规范_v1.md §8 阶段 1）。
- 门禁 = 报告产出 + gap 结论（真实误差显著更高 → 自对弈策略与真实环境存在分布偏移，
  据此调整采样策略而非盲目混数据）。

实际实现效果：
1. 解析 `/analytics/turns/export` 响应 JSON（battle_uid 分组，每回合 state_snapshot）
2. 解码 state_snapshot：Base64(Float64List 312 维，小端字节序，字节序封闭)
   → np.frombuffer(..., dtype='<f8') 恢复 312 维特征
3. 每回合标签由对局 result 生成：win=1.0 / loss=0.0 / draw=0.5
4. 用估值网络（.onnx 优先 / .pt 兜底）预测真实局面胜率，compute_metrics（AUC/准确率/BCE/MSE）
5. 与自对弈验证集 CSV 指标对比 → 输出 gap 报告（JSON + 控制台）：
   - 真实 vs 自对弈整体差异
   - 按 match_type 分组（pvp_human / pvp_ai / assistant_sim ...）
   - masked（data_completeness=partial / names_only）残缺样本单独统计（C5 降权语义）
   - gap 结论：真实 BCE/MSE 显著更高 → 分布偏移

用法：
    # 单模型报告（--model 用 312 维最新件；勿用 tools/ml/models/v2_298 旧件，见 ADR-014）
    python tools/ml/evaluate_real_data.py \
        --model self_play_output/ml_output/value_net.onnx \
        --real-data /tmp/turns_export.json \
        --selfplay-csv tools/ml/data/selfplay_val/batch_v0_001.csv \
        --report-out tools/ml/reports/sim_to_real_report.json

    # 可多次传自对弈 CSV（拼接为对照组）
    python tools/ml/evaluate_real_data.py --model ... --real-data ... \
        --selfplay-csv a.csv b.csv --report-out out.json

分层：Python 工具层，依赖 torch + onnxruntime + numpy + sklearn（与 evaluate.py 同栈）。
"""

import argparse
import base64
import json
import logging
import os
import sys
from pathlib import Path

import numpy as np

# 确保能 import 同级模块
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from evaluate import INPUT_DIM, compute_metrics, load_predictor  # noqa: E402

# 注意：dataset.load_csv 依赖 pandas，仅在提供 --selfplay-csv 时惰性导入
# （真实数据-only 报告无需 pandas，避免损坏/缺失 pandas 环境无法跑真实数据评估）。

logger = logging.getLogger('evaluate_real_data')

# 真实对局 result → 每回合标签（与 analytics_routes.dart 训练侧消费约定一致）。
_RESULT_LABEL = {'win': 1.0, 'loss': 0.0, 'draw': 0.5}


def decode_state_snapshot(b64: str | None) -> np.ndarray | None:
    """解码 Base64(Float64List 312 维，小端) → np.ndarray (312,)。

    Dart 侧 `Float64List` 序列化为 base64（字节序封闭：固定小端），
    与 Python `np.frombuffer(dtype='<f8')` 字节序一致。
    解码失败 / 维度不符返回 None（调用方跳过该样本）。
    """
    if not b64:
        return None
    try:
        raw = base64.b64decode(b64)
        arr = np.frombuffer(raw, dtype='<f8')
        if arr.size != INPUT_DIM:
            logger.warning('state_snapshot 维度 %d != INPUT_DIM %d，跳过', arr.size, INPUT_DIM)
            return None
        return arr.astype(np.float32)
    except (ValueError, TypeError) as e:
        logger.warning('state_snapshot 解码失败: %s，跳过', e)
        return None


def load_real_features(real_data_path: str) -> dict:
    """解析 export JSON，按 (data_completeness, match_type, assistant_guided) 分组返回特征与标签。

    返回：{'samples': [(features, label, match_type, completeness, guided)], 'stats': {...}}
    """
    with open(real_data_path, 'r', encoding='utf-8') as f:
        battles = json.load(f)

    samples = []
    n_missing_snapshot = 0
    n_battles = len(battles) if isinstance(battles, list) else 0

    if not isinstance(battles, list):
        raise ValueError('export JSON 顶层应为数组（battle_uid 分组列表）')

    for battle in battles:
        result = battle.get('result')
        label = _RESULT_LABEL.get(result)
        if label is None:
            logger.warning('battle %s result=%r 非 win/loss/draw，跳过', battle.get('battle_uid'), result)
            continue
        completeness = battle.get('data_completeness')  # None=full / partial / names_only
        match_type = battle.get('match_type') or 'unknown'
        # ADR-014 助手指导污染防护：1 = 该对局在 AI 军师指导下操作
        # （assistant_sim/manual_record），训练侧据此将 guided 数据降权/分流，
        # 切断「AI 建议 → 玩家执行 → 数据回流」策略污染自反馈回路。
        guided = int(battle.get('assistant_guided') or 0)
        turns = battle.get('turns') or []
        for turn in turns:
            features = decode_state_snapshot(turn.get('state_snapshot'))
            if features is None:
                n_missing_snapshot += 1
                continue
            samples.append({
                'features': features,
                'label': label,
                'match_type': match_type,
                'completeness': completeness,
                'guided': guided,
            })

    stats = {
        'battles': n_battles,
        'samples_with_features': len(samples),
        'samples_missing_snapshot': n_missing_snapshot,
    }
    logger.info('真实数据解析：%d 局 / %d 有特征样本 / %d 缺特征',
                n_battles, len(samples), n_missing_snapshot)
    return {'samples': samples, 'stats': stats}


def _evaluate_group(predict_fn, samples: list[dict], name: str, out: dict):
    """对一组样本（features/label）跑指标并写入报告。"""
    if not samples:
        out[name] = {'n_samples': 0}
        return
    features = np.stack([s['features'] for s in samples], axis=0)
    labels = np.array([s['label'] for s in samples], dtype=np.float64)
    preds = predict_fn(features).flatten()
    metrics = compute_metrics(preds, labels)
    # 分组内再按 match_type 细分
    by_type: dict[str, int] = {}
    for s in samples:
        by_type[s['match_type']] = by_type.get(s['match_type'], 0) + 1
    metrics['n_by_match_type'] = dict(sorted(by_type.items()))
    out[name] = metrics


def build_report(
    model_path: str,
    real_data_path: str,
    selfplay_csv_paths: list[str],
) -> dict:
    """构建 sim-to-real gap 报告。"""
    predict_fn = load_predictor(model_path)

    # 真实数据：整体 + full（无残缺标记） + partial（masked，C5 降权语义）+ 按类型
    real = load_real_features(real_data_path)
    samples = real['samples']
    full = [s for s in samples if s['completeness'] in (None, '')]
    partial = [s for s in samples if s['completeness'] not in (None, '')]

    out: dict = {'model': model_path, 'real_data': real['stats']}
    _evaluate_group(predict_fn, samples, 'real_all', out)
    _evaluate_group(predict_fn, full, 'real_full', out)
    _evaluate_group(predict_fn, partial, 'real_masked', out)

    # ADR-014 助手指导污染防护：guided（assistant_sim/manual_record，策略污染源）
    # vs unguided（纯人类决策）分组——若 guided 组指标显著偏离 unguided，
    # 提示自反馈污染存在，融合时应对 guided 数据降权/分流。
    guided = [s for s in samples if s['guided']]
    unguided = [s for s in samples if not s['guided']]
    _evaluate_group(predict_fn, guided, 'real_guided', out)
    _evaluate_group(predict_fn, unguided, 'real_unguided', out)

    # 自对弈验证集（对照组）：load_csv 拼接（惰性导入，避免无 pandas 环境无法运行）
    if selfplay_csv_paths:
        from dataset import load_csv  # noqa: PLC0415

        selfplay_features = []
        selfplay_labels = []
        for path in selfplay_csv_paths:
            feats, labels, _ = load_csv(path)
            selfplay_features.append(feats)
            selfplay_labels.append(labels)
        sp_feats = np.concatenate(selfplay_features, axis=0)
        sp_labels = np.concatenate(selfplay_labels, axis=0)
        sp_preds = predict_fn(sp_feats).flatten()
        out['selfplay_val'] = compute_metrics(sp_preds, sp_labels)

    # gap 结论：真实 vs 自对弈的 BCE/MSE 差异（标尺见 ADR-014 3a 门禁）
    _append_gap_conclusion(out)
    return out


def _append_gap_conclusion(out: dict):
    """计算真实 vs 自对弈的 gap 结论（ADR-014 3a 阶段 1 门禁）。"""
    real = out.get('real_all') or {}
    sp = out.get('selfplay_val') or {}
    conclusion = []
    if real.get('n_samples', 0) == 0:
        conclusion.append('真实数据无有效特征样本：无法评估，需先打通 battle_turns 特征链路（3c 前置）。')
    elif sp.get('n_samples', 0) == 0:
        conclusion.append('缺少自对弈验证集对照组：仅报告真实数据指标，无 gap 结论。')
    else:
        gap_bce = real['bce'] - sp['bce']
        gap_mse = real['mse'] - sp['mse']
        if gap_bce > 0.05 or gap_mse > 0.02:
            conclusion.append(
                f'检测到 sim-to-real gap：真实 BCE={real["bce"]:.4f} > 自对弈 BCE={sp["bce"]:.4f}'
                f'（Δ{gap_bce:+.4f}）。建议调整采样策略（如提高 plaza 阵容占比），暂不盲目混数据。'
            )
        else:
            conclusion.append(
                f'未发现显著分布偏移：真实 BCE={real["bce"]:.4f} vs 自对弈 BCE={sp["bce"]:.4f}'
                f'（Δ{gap_bce:+.4f}）。可继续采集，数据量达标后进入阶段 2 融合评估。'
            )
    out['gap_conclusion'] = conclusion


def print_report(report: dict):
    """控制台打印报告。"""
    def row(name: str):
        m = report.get(name) or {}
        if m.get('n_samples', 0) == 0:
            print(f'  {name}: 无样本')
            return
        print(f'  {name}: n={m["n_samples"]} AUC={m["auc"]:.4f} '
              f'ACC={m["accuracy"]:.4f} BCE={m["bce"]:.4f} MSE={m["mse"]:.4f} '
              f'by_type={m.get("n_by_match_type", {})}')

    print('\n=== 真实对局预测误差报告（sim-to-real gap）===')
    print(f'模型: {report["model"]}')
    print(f'真实数据: {report["real_data"]}')
    row('real_all')
    row('real_full')
    row('real_masked')
    row('selfplay_val')
    print('\n=== gap 结论 ===')
    for line in report.get('gap_conclusion', []):
        print(f'  - {line}')


def main():
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(name)s: %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    parser = argparse.ArgumentParser(description='真实对局预测误差报告（3a 阶段 1 门禁）')
    parser.add_argument('--model', required=True, help='估值网络模型路径（.onnx / .pt）')
    parser.add_argument('--real-data', required=True,
                        help='/analytics/turns/export 响应 JSON 文件路径')
    parser.add_argument('--selfplay-csv', nargs='*', default=[],
                        help='自对弈验证集 CSV 路径列表（对照组，可空）')
    parser.add_argument('--report-out', default=None,
                        help='报告 JSON 输出路径（不传则仅控制台打印）')
    args = parser.parse_args()

    report = build_report(args.model, args.real_data, args.selfplay_csv)
    print_report(report)

    if args.report_out:
        out_path = Path(args.report_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        logger.info('报告已写入: %s', out_path)


if __name__ == '__main__':
    main()
