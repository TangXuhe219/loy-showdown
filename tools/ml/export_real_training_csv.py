"""真实对局 turns 导出 → 自对弈同构训练 CSV（ADR-137 P-B3，V6 SFT 数据面）。

实际实现效果：
- 输入 = `GET /admin/analytics/turns/export` 的响应 JSON（battle_uid 分组数组，
  契约见 battle-server `routes/admin_analytics.rs::export_turns`）；
- 解码每回合 `state_snapshot`（Base64 f64 LE，**v5 冻结口径 312 维**——ADR-070 R2，
  wasm `encode_state_features` 观测契约，与既有 battle_turns 数据一致）；
- 输出 = 自对弈 CSV 同构（`game_index,turn,side_idx,winner_idx,end_reason,label,
  chosen_skill,final_skill,skill_choice,f0..f311`）——**直接可喂
  `train_value_net.py --input-dim 312`**（读端按列名取数，多出的 meta 列无影响）；
- 标签口径与 `recorder.rs::compute_label` 二值语义一致：win=1.0 / loss=0.0 / draw=0.5，
  `end_reason='real_pvp'`（区别于自对弈 max_turns 软标签局——真实局 draw 是真平局）。

设计决策：
- side_idx 恒 0：battle_turns 特征一律我方视角编码（battleTurnRecorder 同口径）；
- `data_completeness='names_only'` 局跳过（无特征）；快照解码失败/维度不符行跳过并计数；
- `assistant_guided=1` 局默认保留（manifest 计数上报），`--exclude-guided` 可排除
  （ADR-014 指导污染防护：guided 局训练侧分流/降权由消费方决定，本工具不静默丢弃）。

用法：
    # 服务器导出（admin token）后组装：
    python tools/ml/export_real_training_csv.py \
        --export /tmp/turns_export.json --out-dir tools/ml/training_data/real_pvp_001

分层：Python 工具层，仅依赖标准库 + 无第三方（CSV 手写对齐 recorder.rs 格式）。
"""

import argparse
import base64
import json
import logging
from pathlib import Path

import numpy as np

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger('export_real_csv')

# 真实对局 result → 标签（与 recorder.rs compute_label 二值语义 / evaluate_real_data 一致）。
_RESULT_LABEL = {'win': 1.0, 'loss': 0.0, 'draw': 0.5}

# wasm encode_state_features = v5 冻结口径（ADR-070 R2）。
V5_INPUT_DIM = 312


def decode_snapshot(b64: str | None, input_dim: int) -> np.ndarray | None:
    if not b64:
        return None
    try:
        arr = np.frombuffer(base64.b64decode(b64), dtype='<f8')
    except (ValueError, TypeError):
        return None
    if arr.size != input_dim:
        return None
    return arr


def main() -> None:
    ap = argparse.ArgumentParser(description='真实对局 turns 导出 → 训练 CSV（ADR-137 P-B3）')
    ap.add_argument('--export', required=True, help='/admin/analytics/turns/export 响应 JSON 路径')
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--input-dim', type=int, default=0,
                    help='快照维度；0=自动检测（推荐，服务端 3008/312 口径不一致时防静默跳过）。'
                         '固定口径可显式传 312（v5 冻结）或 3008（v8）')
    ap.add_argument('--exclude-guided', action='store_true',
                    help='排除 assistant_guided=1 局（ADR-014 指导污染防护分流）')
    ap.add_argument('--match-type', default=None, help='可选：只保留该 match_type 局')
    args = ap.parse_args()

    battles = json.loads(Path(args.export).read_text(encoding='utf-8'))
    if not isinstance(battles, list):
        raise SystemExit('export JSON 顶层应为数组（battle_uid 分组列表）')

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    csv_path = out_dir / 'real_turns_000.csv'

    # 维度自动检测（ADR-184 P1）：服务端 state_features 当前可能是 3008（v8），
    # 协议/旧导出默认 312；固定默认会把所有行按维度不符跳过。以第一条有效快照为准。
    auto_detected = args.input_dim == 0
    if auto_detected:
        detected = None
        for battle in battles:
            for turn in battle.get('turns') or []:
                b64 = turn.get('state_snapshot')
                if not b64:
                    continue
                try:
                    arr = np.frombuffer(base64.b64decode(b64), dtype='<f8')
                except (ValueError, TypeError):
                    continue
                if arr.size:
                    detected = int(arr.size)
                    break
            if detected:
                break
        if not detected:
            raise SystemExit('无法自动检测 state_snapshot 维度：导出 JSON 内没有有效快照')
        args.input_dim = detected
        logger.info('自动检测 state_snapshot 维度 = %d', detected)
        if detected != V5_INPUT_DIM:
            logger.warning(
                '快照维度 %d ≠ 协议 v5 冻结口径 %d（服务端 encode_state_features 可能已切 v8）；'
                '已按实际维度导出，建议同步修复服务端/协议口径（ADR-184 P1）',
                detected, V5_INPUT_DIM,
            )

    meta_cols = ['game_index', 'turn', 'side_idx', 'winner_idx', 'end_reason', 'label',
                 'chosen_skill', 'final_skill', 'skill_choice']
    header = ','.join(meta_cols + [f'f{i}' for i in range(args.input_dim)])

    n_rows = 0
    n_games = 0
    skipped = {'names_only': 0, 'bad_result': 0, 'no_snapshot': 0, 'guided_excluded': 0,
               'match_type_filtered': 0}
    by_match_type: dict[str, int] = {}
    guided_games = 0
    with csv_path.open('w', encoding='utf-8', newline='') as f:
        f.write(header + '\n')
        for gi, battle in enumerate(battles):
            result = battle.get('result')
            label = _RESULT_LABEL.get(result)
            if label is None:
                skipped['bad_result'] += 1
                continue
            if battle.get('data_completeness') == 'names_only':
                skipped['names_only'] += 1
                continue
            mt = battle.get('match_type') or 'unknown'
            if args.match_type and mt != args.match_type:
                skipped['match_type_filtered'] += 1
                continue
            guided = int(battle.get('assistant_guided') or 0)
            if guided and args.exclude_guided:
                skipped['guided_excluded'] += 1
                continue
            if guided:
                guided_games += 1
            winner_idx = 0 if result == 'win' else (1 if result == 'loss' else -1)
            game_rows = 0
            for turn in battle.get('turns') or []:
                feats = decode_snapshot(turn.get('state_snapshot'), args.input_dim)
                if feats is None:
                    skipped['no_snapshot'] += 1
                    continue
                turn_no = int(turn.get('turn_no') or 0)
                f.write(','.join([
                    str(gi), str(turn_no), '0', str(winner_idx), 'real_pvp', f'{label:.6f}',
                    '', '', '',
                ] + [f'{v:g}' for v in feats]) + '\n')
                game_rows += 1
            if game_rows:
                n_games += 1
                n_rows += game_rows
                by_match_type[mt] = by_match_type.get(mt, 0) + game_rows

    manifest = {
        'kind': 'real_pvp_training_csv',
        'adr': 'ADR-137 P-B3',
        'source_export': str(Path(args.export)),
        'input_dim': args.input_dim,
        'input_dim_auto_detected': auto_detected,
        'encoder_version': ('v5-312-frozen (wasm encode_state_features, ADR-070 R2)'
                            if args.input_dim == V5_INPUT_DIM
                            else f'unknown-{args.input_dim} (detected; server/protocol drift, ADR-184 P1)'),
        'games': n_games,
        'rows': n_rows,
        'by_match_type': dict(sorted(by_match_type.items())),
        'guided_games': guided_games,
        'skipped': skipped,
        'label_semantics': 'win=1.0 / loss=0.0 / draw=0.5；end_reason=real_pvp',
        'consume': f'python tools/ml/train_value_net.py --data-dir {out_dir} '
                   f'--input-dim {args.input_dim} ...',
    }
    manifest_path = out_dir / 'real_export_manifest.json'
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    logger.info('完成：%d 局 / %d 行 → %s（跳过 %s）', n_games, n_rows, csv_path, skipped)
    if n_rows == 0:
        logger.warning('无有效行——检查导出内容 / 维度口径（--input-dim 当前 %d）', args.input_dim)


if __name__ == '__main__':
    main()
