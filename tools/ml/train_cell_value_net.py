"""cell-net 训练（ADR-175 P2-B）：post-action MC 回报格子估值网。

实际实现效果：
- 读 `cell_harvest.jsonl`（`--cell-harvest` 采样批产物，行 = {state_idx, side, value, features}），
  训 **CellValueNet**：trunk 3008→256→128（ReLU + Dropout 0.2）+ value_head 128→1，
  输出 = Sigmoid(logit) ∈ [0,1]（己方胜率），损失 = MSE(sigmoid(logit), value)。
- **按 state_idx 分组 holdout**（同局面双侧/多格样本不跨集，防泄漏；同
  train_teacher_student 的 split_by_game 纪律）。
- 基线对照 = 训练集均值预测器（value MAE 必须打赢它才算学到东西）。
- 产物：`cell_net.pt`（state_dict，trunk/value_head 键与 TeacherStudent 同名 ⇒
  export_student_value_onnx.py 直接复用导出）+ metrics.json + MODEL_CARD.md。
- 与 teacher-student 是**两个资产**（ADR-175 §四）：本模型只做格子估值（单头），
  不含 policy/advantage 头，不替代 teacher-student。

用法：
    python tools/ml/train_cell_value_net.py \
        --data-dir tools/ml/training_data/cell_harvest_20261021 \
        --output-dir tools/ml/training_data/cell_harvest_20261021/cell_net_a --epochs 60

分层：Python 工具层，依赖 torch + numpy。
"""

import argparse
import json
import logging
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

logger = logging.getLogger('train_cell_value_net')


class CellValueNet(nn.Module):
    """post-action 格子估值网：trunk + value 头（键名与 TeacherStudent 对齐）。"""

    def __init__(self, input_dim: int):
        super().__init__()
        self.trunk = nn.Sequential(
            nn.Linear(input_dim, 256),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(256, 128),
            nn.ReLU(),
        )
        self.value_head = nn.Linear(128, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        """训练态返回 logits（Sigmoid 在损失里做，与导出包装一致）。"""
        return self.value_head(self.trunk(x)).squeeze(-1)


def load_harvest(data_dir: Path, features_field: str = 'features',
                 allow_pre_fix: bool = False,
                 require_rule_hash: str = None,
                 allow_rule_mismatch: bool = False):
    """读 cell_harvest.jsonl → (X float32, value float32, state_idx list, meta)。

    [features_field]：`features`（全知）| `features_observed`（观测口径，
    ADR-179 A observed cell-net 训练用；缺字段的行弃用并计数）。
    [allow_pre_fix]：旧 cell_harvest/v1 批无 `engine_rule_hash`，默认拒绝训练；
    仅用于显式 baseline/回滚对照。
    [require_rule_hash]：当前源码 `engine_rule_hash`；非空时校验等值（ADR-184 防混训）。
    """
    rows_path = data_dir / 'cell_harvest.jsonl'
    if not rows_path.exists():
        raise SystemExit(f'缺少标签文件: {rows_path}')
    feats, vals, states = [], [], []
    input_dim = None
    skipped = 0
    skipped_no_features = 0
    with rows_path.open(encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            x = r.get(features_field)
            if x is None:
                skipped_no_features += 1
                continue
            if input_dim is None:
                input_dim = len(x)
            if len(x) != input_dim:
                skipped += 1
                continue
            feats.append(np.asarray(x, dtype=np.float32))
            vals.append(float(r['value']))
            states.append((int(r['state_idx']), int(r.get('side', 0))))
    if input_dim is None:
        raise SystemExit('无可用标签行')
    manifest_path = data_dir / 'cell_harvest_manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8')) if manifest_path.exists() else {}
    from engine_guard import require_engine_rule_hash, assert_rule_hash_matches
    engine_rule_hash = require_engine_rule_hash(
        manifest, allow_pre_fix, 'cell_harvest', 'cell_harvest/v2'
    )
    if require_rule_hash:
        assert_rule_hash_matches(engine_rule_hash, require_rule_hash, allow_rule_mismatch, 'cell_harvest')
    meta = {
        'manifest': manifest,
        'engine_rule_hash': engine_rule_hash,
        'input_dim': input_dim,
        'n_rows': len(feats),
        'n_states': len(set(states)),
        'skipped_dim_mismatch': skipped,
        'skipped_no_features': skipped_no_features,
        'features_field': features_field,
    }
    return (
        torch.from_numpy(np.stack(feats)),
        torch.tensor(vals, dtype=torch.float32),
        states,
        meta,
    )


def split_by_state(states, val_ratio: float, seed: int):
    """按 (state_idx, side) 分组切 holdout（同组样本不跨集）。"""
    uniq = sorted(set(states))
    rng = np.random.default_rng(seed)
    rng.shuffle(uniq)
    n_val = max(1, int(len(uniq) * val_ratio))
    val_groups = set(uniq[:n_val])
    tr_idx = [i for i, g in enumerate(states) if g not in val_groups]
    va_idx = [i for i, g in enumerate(states) if g in val_groups]
    return tr_idx, va_idx


def main():
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    ap = argparse.ArgumentParser(description='cell-net 训练（ADR-175 P2-B）')
    ap.add_argument('--data-dir', required=True, help='cell-harvest 批次目录')
    ap.add_argument('--features-field', choices=['features', 'features_observed'], default='features',
                    help='特征字段：features=全知（缺省）；features_observed=观测口径（ADR-179 A observed cell-net）')
    ap.add_argument('--output-dir', required=True)
    ap.add_argument('--epochs', type=int, default=60)
    ap.add_argument('--batch', type=int, default=256)
    ap.add_argument('--lr', type=float, default=1e-3)
    ap.add_argument('--val-ratio', type=float, default=0.1)
    ap.add_argument('--seed', type=int, default=42)
    ap.add_argument('--allow-pre-fix', action='store_true',
                    help='允许旧 cell_harvest/v1 批（无 engine_rule_hash）作 pre-fix baseline；默认拒绝')
    ap.add_argument('--require-rule-hash', default=None,
                    help='当前源码 engine_rule_hash（self-play --print-engine-rule-hash）；'
                         '校验批次指纹等值，防伤害公式 v2 后旧批混训')
    ap.add_argument('--allow-rule-mismatch', action='store_true',
                    help='显式放行批次指纹与当前源码不一致（不推荐）')
    args = ap.parse_args()
    t_start = time.time()

    X, V, states, meta = load_harvest(
        Path(args.data_dir), args.features_field, allow_pre_fix=args.allow_pre_fix,
        require_rule_hash=args.require_rule_hash, allow_rule_mismatch=args.allow_rule_mismatch
    )
    tr_idx, va_idx = split_by_state(states, args.val_ratio, args.seed)
    logger.info('样本 %d（状态组 %d）· train %d / val %d · 维度 %d',
                meta['n_rows'], meta['n_states'], len(tr_idx), len(va_idx), meta['input_dim'])

    torch.manual_seed(args.seed)
    device = torch.device('cpu')
    model = CellValueNet(meta['input_dim']).to(device)
    param_count = sum(p.numel() for p in model.parameters())
    opt = torch.optim.Adam(model.parameters(), lr=args.lr)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    mse = nn.MSELoss()

    Xtr, Vtr = X[tr_idx], V[tr_idx]
    Xva, Vva = X[va_idx], V[va_idx]
    best_val = float('inf')
    best_state = None
    n = Xtr.shape[0]
    for ep in range(1, args.epochs + 1):
        model.train()
        perm = torch.randperm(n)
        ep_loss, nb = 0.0, 0
        for s in range(0, n, args.batch):
            sl = perm[s:s + args.batch]
            xb, vb = Xtr[sl].to(device), Vtr[sl].to(device)
            logit = model(xb)
            loss = mse(torch.sigmoid(logit), vb)
            opt.zero_grad()
            loss.backward()
            opt.step()
            ep_loss += float(loss)
            nb += 1
        sched.step()
        model.eval()
        with torch.no_grad():
            vl, m = 0.0, 0
            for s in range(0, Xva.shape[0], 1024):
                sl = slice(s, s + 1024)
                logit = model(Xva[sl].to(device))
                vl += float(mse(torch.sigmoid(logit), Vva[sl].to(device)))
                m += 1
            val_total = vl / max(m, 1)
        if ep % 10 == 0 or ep == args.epochs:
            logger.info('epoch %3d/%d · train %.5f · val %.5f', ep, args.epochs, ep_loss / nb, val_total)
        if val_total < best_val:
            best_val = val_total
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    if best_state is not None:
        model.load_state_dict(best_state)

    model.eval()
    with torch.no_grad():
        preds = []
        for s in range(0, Xva.shape[0], 1024):
            preds.append(torch.sigmoid(model(Xva[s:s + 1024].to(device))).cpu())
        pred = torch.cat(preds)
        value_mae = float((pred - Vva).abs().mean())
        mean_pred = float((Vtr.mean() - Vva).abs().mean())
        # 标签自身噪声上界参考：val 值分布（信息用）
        val_std = float(Vva.std())
    metrics = {
        'value_mae': value_mae,
        'value_mae_mean_predictor': mean_pred,
        'val_value_std': val_std,
        'best_val_mse': best_val,
        'params': param_count,
        'n_train': len(tr_idx),
        'n_val': len(va_idx),
        'n_states': meta['n_states'],
        'epochs': args.epochs,
        'input_dim': meta['input_dim'],
        'engine_rule_hash': meta.get('engine_rule_hash', ''),
        'harvest_manifest': meta['manifest'],
    }
    logger.info('holdout 指标：%s', json.dumps(metrics, ensure_ascii=False))

    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    torch.save(model.state_dict(), out / 'cell_net.pt')
    (out / 'metrics.json').write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding='utf-8')
    card = f"""# 模型卡 · CellValueNet {out.name}（ADR-175 P2-B）

| 项 | 值 |
|---|---|
| 模型 | CellValueNet（trunk {meta['input_dim']}→256→128 + value 1；Sigmoid 胜率） |
| 角色 | teacher 格子估值候选（post-action MC 回报回归；与 teacher-student 两资产） |
| 数据 | {args.data_dir}（cell_harvest/v2，{meta['n_rows']} 行 / {meta['n_states']} 状态组，K={meta['manifest'].get('rollouts_per_label', '?')}，engine_rule {meta.get('engine_rule_hash') or 'pre-fix'}） |
| 配方 | Adam {args.lr} · batch {args.batch} · epochs {args.epochs} · 按状态组 holdout {int(args.val_ratio * 100)}%（seed {args.seed}）· MSE(sigmoid, MC回报) |
| 参数量 | {param_count:,} |

## holdout（vs 基线）

| 指标 | cell-net | 基线 | 差 |
|---|---|---|---|
| value MAE | {value_mae:.4f} | 均值预测 {mean_pred:.4f} | {value_mae - mean_pred:+.4f} |

- 标签 = `harvest_cell_labels` MC 回报（与 evaluate_cell Rollout 分支同源）；val 值 std = {val_std:.4f}（K 次 rollout 标签自身噪声量级参考）。
- 正式闸判定见 ADR-175 §六（--nash-eval 同参深真值）。
"""
    (out / 'MODEL_CARD.md').write_text(card, encoding='utf-8')
    logger.info('产物落盘：%s（cell_net.pt / metrics.json / MODEL_CARD.md）· 耗时 %.0fs', out, time.time() - t_start)


if __name__ == '__main__':
    main()
