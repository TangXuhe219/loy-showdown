"""teacher student 三头训练（ADR-137 P-A3）。

实际实现效果：
- 输入 = ADR-117 P1 采样器产出的 `teacher_labels.jsonl`（ADR-137 D-A3 增补
  features/encoder_version/action_slot_count/slot 后的批次）+ `teacher_batch_manifest.json`；
- student = trunk MLP（input_dim→256→128，对齐 value net 形态）三头：
  value（1，Sigmoid vs value_target，MSE）、
  policy（ACTION_SLOT_COUNT logits，candidates 掩码 softmax，soft CE vs policy_target）、
  advantage（ACTION_SLOT_COUNT，掩码 Huber vs advantage）；
- holdout 按 game_id 切（seed 42，防同局相邻决策点泄漏，对齐 train_value_net 纪律）；
- 指标（holdout）：value MAE、policy top-1 命中 + KL(t‖s)、advantage MAE，
  附三条基线（value=训练均值预测 / policy=uniform 与训练集 teacher-argmax 多数槽 / adv=全零预测）；
- 产物：`student.pt` + `metrics.json` + `MODEL_CARD.md`（--output-dir）。

设计决策：
- 槽位真源 = 引擎（`battle_action::action_slot` v1，61 槽）；本脚本从 manifest 读
  action_slot_count，样本 candidates[].slot 对齐，**禁本地自造布局**（L1-016/L1-018）。
- 含 null slot 候选的样本整条弃用并计数（引擎口径：越界不在训练面，L1-019 不猜不造）。
- policy 损失只对 candidates 槽位计算（被 ActionPruner 裁剪的动作不在训练面——
  掩码语义与 schema「不是零概率，是不在训练面」天然一致）。
- 混合策略跨 seed 高 KL（teacher 估噪）是已知画像：top-1 命中看「排序一致性」，
  KL 看分布贴合，两者分开报告，不以单一指标下结论。

用法：
    python tools/ml/train_teacher_student.py \
        --data-dir tools/ml/training_data/teacher_p1_400g \
        --output-dir tools/ml/models/teacher_student_v1_336_a --epochs 60

分层：Python 工具层，依赖 torch + numpy（无 pandas 依赖，JSONL 直读）。
"""

import argparse
import json
import logging
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger('train_teacher_student')


# ────────────────────────────── 模型 ──────────────────────────────


class TeacherStudent(nn.Module):
    """三头 student：trunk 共享，value/policy/advantage 三头（ADR-137 D-A5）。

    policy 头输出全槽位 logits，训练/推理一律配合 candidates 掩码使用
    （掩码外 logits 置 -inf 后 softmax）。
    """

    def __init__(self, input_dim: int, slot_count: int):
        super().__init__()
        self.trunk = nn.Sequential(
            nn.Linear(input_dim, 256),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(256, 128),
            nn.ReLU(),
        )
        self.value_head = nn.Linear(128, 1)
        self.policy_head = nn.Linear(128, slot_count)
        self.adv_head = nn.Linear(128, slot_count)

    def forward(self, x: torch.Tensor):
        t = self.trunk(x)
        return (
            self.value_head(t).squeeze(-1),   # logits 域 [0,1] 经 Sigmoid 使用
            self.policy_head(t),              # (N, S) logits（未掩码）
            self.adv_head(t),                 # (N, S) 原值
        )


def masked_log_softmax(logits: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    """candidates 掩码 softmax：掩码外置 -inf（全零掩码行调用方保证不出现）。"""
    neg = torch.finfo(logits.dtype).min
    return torch.log_softmax(logits.masked_fill(~mask, neg), dim=-1)


# ────────────────────────────── 数据 ──────────────────────────────


def load_teacher_dataset(data_dir: Path, features_field: str = 'features',
                         allow_pre_fix: bool = False,
                         require_rule_hash: str = None,
                         allow_rule_mismatch: bool = False,
                         policy_target_field: str = 'policy_target',
                         merge_dirs=None):
    """读 teacher 批次 → (X, mask, policy, adv, value, game_ids, meta)。

    弃用规则：candidates 含 null slot 的样本整条弃用（计数上报）；
    features 维度以首个样本为准，不一致样本弃用（口径混批防御）。
    [features_field]：`features`（全知，缺省）| `features_observed`（观测口径，
    ADR-179 玩家侧网训练用；该字段为 null 的样本弃用并计数）。
    [policy_target_field]：`policy_target`（风格软标签，缺省）| `strength_policy_target`
    （ADR-505 §17 棋力软标签：强搜索 q_mean softmax，不混风格权重；批次缺该字段的样本弃用）。
    [allow_pre_fix]：旧 teacher_label/v2 批无 `engine_rule_hash`，默认拒绝训练；
    仅用于显式 baseline/回滚对照，不作为新引擎的训练数据。
    [require_rule_hash]：当前源码 `engine_rule_hash`（self-play
    `--print-engine-rule-hash` 打印）；非空时校验批次指纹与其等值（ADR-184 防混训，
    伤害公式 v2 后旧批不得训进新引擎）。不一致需 `allow_rule_mismatch` 显式放行。
    [merge_dirs]：可选额外批次目录（共享同一 manifest 契约；按 sample_id 去重、game_id 加
    目录前缀防跨批同名局泄漏）。
    """
    from engine_guard import require_engine_rule_hash, assert_rule_hash_matches
    dirs = [Path(data_dir)] + [Path(p) for p in (merge_dirs or [])]
    manifest = None
    engine_rule_hash = None
    slot_count = None
    encoder_version = None
    feats, masks, pols, advs, vals, games = [], [], [], [], [], []
    seen_samples = set()
    skipped_null_slot = 0
    skipped_dim = 0
    skipped_no_features = 0
    skipped_no_target = 0
    skipped_duplicate = 0
    input_dim = None
    merged_from = []
    for di, ddir in enumerate(dirs):
        manifest_path = ddir / 'teacher_batch_manifest.json'
        if not manifest_path.exists():
            raise SystemExit(f'缺少批次清单: {manifest_path}')
        m = json.loads(manifest_path.read_text(encoding='utf-8'))
        er_hash = require_engine_rule_hash(m, allow_pre_fix, 'teacher', 'teacher_label/v3')
        if require_rule_hash:
            assert_rule_hash_matches(er_hash, require_rule_hash, allow_rule_mismatch, 'teacher')
        m_slot = int(m['action_slot_count'])
        m_enc = m.get('encoder_version', 'unknown')
        if manifest is None:
            manifest = m
            engine_rule_hash = er_hash
            slot_count = m_slot
            encoder_version = m_enc
        elif m_enc != encoder_version or m_slot != slot_count or er_hash != engine_rule_hash:
            raise SystemExit(
                f'合并批次契约不一致: {ddir} encoder={m_enc}/{encoder_version} '
                f'slots={m_slot}/{slot_count} rule={er_hash}/{engine_rule_hash}'
            )
        merged_from.append(m.get('batch_id'))
        rows_path = ddir / 'teacher_labels.jsonl'
        with rows_path.open(encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                sid = r.get('sample_id')
                if sid is not None:
                    # 去重按 (目录, sample_id)：不同冻结集 seed 的 game_id 可能同为 g000，
                    # 同 sample_id 但状态不同（game_id 已按目录前缀区分 holdout）；目录内重复才弃用。
                    key = (di, sid)
                    if key in seen_samples:
                        skipped_duplicate += 1
                        continue
                    seen_samples.add(key)
                cands = r['candidates']
                if any(c.get('slot') is None for c in cands):
                    skipped_null_slot += 1
                    continue
                target = r.get(policy_target_field)
                if target is None or len(target) != len(cands):
                    skipped_no_target += 1
                    continue
                x = r.get(features_field)
                if x is None:
                    skipped_no_features += 1
                    continue
                if input_dim is None:
                    input_dim = len(x)
                if len(x) != input_dim or not cands:
                    skipped_dim += 1
                    continue
                mask = np.zeros(slot_count, dtype=bool)
                pol = np.zeros(slot_count, dtype=np.float32)
                adv = np.zeros(slot_count, dtype=np.float32)
                for c, p, a in zip(cands, target, r['advantage']):
                    mask[c['slot']] = True
                    pol[c['slot']] = p
                    adv[c['slot']] = a
                feats.append(np.asarray(x, dtype=np.float32))
                masks.append(mask)
                pols.append(pol)
                advs.append(adv)
                vals.append(float(r['value_target']))
                gid = r['game_id']
                if di > 0:
                    gid = f'm{di}:{gid}'
                games.append(gid)
    if input_dim is None:
        raise SystemExit('无可用样本（全部被弃用或文件为空）')
    meta = {
        'manifest': manifest,
        'slot_count': slot_count,
        'encoder_version': encoder_version,
        'engine_rule_hash': engine_rule_hash,
        'input_dim': input_dim,
        'n_samples': len(feats),
        'n_games': len(set(games)),
        'skipped_null_slot': skipped_null_slot,
        'skipped_dim_mismatch': skipped_dim,
        'skipped_no_features': skipped_no_features,
        'skipped_no_target': skipped_no_target,
        'skipped_duplicate': skipped_duplicate,
        'features_field': features_field,
        'policy_target_field': policy_target_field,
        'merged_from': [b for b in merged_from if b is not None],
    }
    return (
        torch.from_numpy(np.stack(feats)),
        torch.from_numpy(np.stack(masks)),
        torch.from_numpy(np.stack(pols)),
        torch.from_numpy(np.stack(advs)),
        torch.tensor(vals, dtype=torch.float32),
        games,
        meta,
    )


def split_by_game(games, val_ratio: float, seed: int):
    """按局切 holdout（同局相邻决策点不跨集）。返回 train/val 索引列表。"""
    uniq = sorted(set(games))
    rng = np.random.default_rng(seed)
    rng.shuffle(uniq)
    n_val = max(1, int(len(uniq) * val_ratio)) if len(uniq) > 1 else 0
    val_games = set(uniq[:n_val])
    tr = [i for i, g in enumerate(games) if g not in val_games]
    va = [i for i, g in enumerate(games) if g in val_games]
    return tr, va


# ────────────────────────────── 指标 ──────────────────────────────


@torch.no_grad()
def evaluate(model, X, mask, pol, adv, val, batch=1024):
    """holdout 指标：value MAE / policy top-1 命中 + KL / advantage MAE。"""
    model.eval()
    n = X.shape[0]
    v_pred, p_top1, p_argmax_t, kl_sum = [], [], [], 0.0
    adv_abs_sum, adv_n = 0.0, 0
    for s in range(0, n, batch):
        sl = slice(s, min(s + batch, n))
        v_logit, p_logit, a_pred = model(X[sl])
        m = mask[sl]
        v_pred.append(torch.sigmoid(v_logit))
        p_logp = masked_log_softmax(p_logit, m)
        # teacher/学生 top-1 都在候选内取（teacher 分布只在候选槽非零）。
        neg = torch.finfo(p_logp.dtype).min
        p_argmax = p_logp.masked_fill(~m, neg).argmax(-1)
        t_argmax = pol[sl].masked_fill(~m, neg).argmax(-1)
        p_top1.append(p_argmax)
        p_argmax_t.append(t_argmax)
        p_prob = p_logp.exp()
        kl_sum += float((pol[sl].clamp_min(1e-9) * (pol[sl].clamp_min(1e-9) / p_prob.clamp_min(1e-9)).log()).sum())
        # a_pred 已是批内张量（model(X[sl]) 输出），不能再套全局切片二次索引
        # （holdout > 1024 行时第二片被切空 → 形状冲突；v1 时代 holdout 962 行未触发）
        adv_abs_sum += float((a_pred - adv[sl]).abs()[m].sum())
        adv_n += int(m.sum())
    v_pred = torch.cat(v_pred)
    value_mae = float((v_pred - val).abs().mean())
    top1 = (torch.cat(p_top1) == torch.cat(p_argmax_t)).float().mean().item()
    return {
        'value_mae': value_mae,
        'policy_top1_hit': top1,
        'policy_kl': kl_sum / n,
        'adv_mae': adv_abs_sum / max(adv_n, 1),
    }


def baselines(pol_train, pol_val, mask_val, adv_val, val_val, val_train):
    """三条对照基线：value=训练均值 / policy=uniform 与多数槽 / adv=全零。"""
    # uniform 基线：候选数均值 1/n 的 top-1 期望命中。
    n_cands = mask_val.sum(-1).float()
    uniform_hit = float((1.0 / n_cands).mean())
    # 多数槽基线：训练集 teacher-argmax 出现最多的槽位，holdout 全预测它（限候选内）。
    tr_argmax = pol_train.argmax(-1)
    majority = int(torch.bincount(tr_argmax).argmax())
    majority_hit = float((mask_val[:, majority] & (pol_val.argmax(-1) == majority)).float().mean())
    return {
        'value_mae_mean_predictor': float((val_train.mean() - val_val).abs().mean()),
        'policy_top1_hit_uniform': uniform_hit,
        'policy_top1_hit_majority_slot': majority_hit,
        'adv_mae_zero_predictor': float(adv_val[mask_val].abs().mean()),
    }


# ────────────────────────────── 训练 ──────────────────────────────


def train(args):
    t_start = time.time()
    X, mask, pol, adv, val, games, meta = load_teacher_dataset(
        Path(args.data_dir), args.features_field, allow_pre_fix=args.allow_pre_fix,
        require_rule_hash=args.require_rule_hash, allow_rule_mismatch=args.allow_rule_mismatch,
        policy_target_field=args.policy_target_field, merge_dirs=args.merge_data_dir,
    )
    logger.info(
        '样本 %d（局 %d）· dim %d · slots %d · 弃用 null_slot=%d dim=%d no_target=%d dup=%d · encoder=%s · target=%s',
        meta['n_samples'], meta['n_games'], meta['input_dim'], meta['slot_count'],
        meta['skipped_null_slot'], meta['skipped_dim_mismatch'], meta['skipped_no_target'],
        meta['skipped_duplicate'], meta['encoder_version'], meta['policy_target_field'],
    )
    if meta['n_samples'] < 50:
        logger.warning('样本量过小（%d），指标仅作冒烟参考', meta['n_samples'])

    tr_idx, va_idx = split_by_game(games, args.val_ratio, args.seed)
    logger.info('按局切分：train %d / val %d（局 %d/%d）', len(tr_idx), len(va_idx),
                len(set(games[i] for i in tr_idx)), len(set(games[i] for i in va_idx)))
    idx = lambda lst, t: t[torch.tensor(lst, dtype=torch.long)]
    Xtr, Mtr, Ptr, Atr, Vtr = (idx(tr_idx, t) for t in (X, mask, pol, adv, val))
    Xva, Mva, Pva, Ava, Vva = (idx(va_idx, t) for t in (X, mask, pol, adv, val))

    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    model = TeacherStudent(meta['input_dim'], meta['slot_count']).to(device)
    param_count = sum(p.numel() for p in model.parameters())
    logger.info('设备 %s · 模型参数 %d', device.type, param_count)

    opt = torch.optim.Adam(model.parameters(), lr=args.lr)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    huber = nn.SmoothL1Loss(reduction='none')
    mse = nn.MSELoss()

    best_val = float('inf')
    best_state = None
    n = Xtr.shape[0]
    for ep in range(1, args.epochs + 1):
        model.train()
        perm = torch.randperm(n)
        ep_loss = ep_p = ep_v = ep_a = 0.0
        nb = 0
        for s in range(0, n, args.batch):
            sl = perm[s:s + args.batch]
            xb, mb, pb, ab, vb = Xtr[sl].to(device), Mtr[sl].to(device), Ptr[sl].to(device), Atr[sl].to(device), Vtr[sl].to(device)
            v_logit, p_logit, a_pred = model(xb)
            logp = masked_log_softmax(p_logit, mb)
            loss_p = -(pb * logp).sum(-1).mean()
            loss_v = mse(torch.sigmoid(v_logit), vb)
            loss_a = huber(a_pred, ab)[mb].mean()
            loss = args.policy_weight * loss_p + args.value_weight * loss_v + args.adv_weight * loss_a
            opt.zero_grad()
            loss.backward()
            opt.step()
            ep_loss += float(loss)
            ep_p += float(loss_p)
            ep_v += float(loss_v)
            ep_a += float(loss_a)
            nb += 1
        sched.step()
        model.eval()
        with torch.no_grad():
            vl, pl, al = 0.0, 0.0, 0.0
            m = 0
            for s in range(0, Xva.shape[0], 1024):
                sl = slice(s, s + 1024)
                xb, mb, pb, ab, vb = Xva[sl].to(device), Mva[sl].to(device), Pva[sl].to(device), Ava[sl].to(device), Vva[sl].to(device)
                v_logit, p_logit, a_pred = model(xb)
                lp = -(pb * masked_log_softmax(p_logit, mb)).sum(-1).mean()
                lv = mse(torch.sigmoid(v_logit), vb)
                la = huber(a_pred, ab)[mb].mean()
                vl += float(lp); pl += float(lv); al += float(la)
                m += 1
            val_total = args.policy_weight * (pl / m) + args.value_weight * (vl / m) + args.adv_weight * (al / m)
        if ep % 10 == 0 or ep == args.epochs:
            logger.info('epoch %3d/%d · train p/v/a %.4f/%.4f/%.4f · val %+.4f',
                        ep, args.epochs, ep_p / nb, ep_v / nb, ep_a / nb, val_total)
        if val_total < best_val:
            best_val = val_total
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    if best_state is not None:
        model.load_state_dict(best_state)

    metrics = evaluate(model, Xva, Mva, Pva, Ava, Vva)
    bl = baselines(Ptr, Pva, Mva, Ava, Vva, Vtr)
    metrics_all = {**metrics, **bl, 'best_val_total': best_val, 'params': param_count,
                   'n_train': len(tr_idx), 'n_val': len(va_idx),
                   'epochs': args.epochs, 'weights': (args.policy_weight, args.value_weight, args.adv_weight),
                   'data': meta['manifest'].get('batch_id'), 'encoder_version': meta['encoder_version'],
                   'engine_rule_hash': meta.get('engine_rule_hash', ''),
                   'features_field': meta.get('features_field', 'features'),
                   'policy_target_field': meta.get('policy_target_field', 'policy_target'),
                   'merged_from': meta.get('merged_from', []),
                   'skipped_no_features': meta.get('skipped_no_features', 0),
                   'skipped_no_target': meta.get('skipped_no_target', 0),
                   'skipped_duplicate': meta.get('skipped_duplicate', 0),
                   'input_dim': meta['input_dim'], 'slot_count': meta['slot_count']}
    logger.info('holdout 指标：%s', json.dumps(metrics_all, ensure_ascii=False, indent=2))

    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    torch.save(model.state_dict(), out / 'student.pt')
    (out / 'metrics.json').write_text(json.dumps(metrics_all, ensure_ascii=False, indent=2), encoding='utf-8')
    write_model_card(out, metrics_all, meta, args, param_count, time.time() - t_start)
    logger.info('产物落盘：%s（student.pt / metrics.json / MODEL_CARD.md）', out)
    return metrics_all


def write_model_card(out: Path, m, meta, args, param_count, elapsed_s):
    bl_diff = {
        'policy_top1_hit_vs_uniform': m['policy_top1_hit'] - m['policy_top1_hit_uniform'],
        'policy_top1_hit_vs_majority': m['policy_top1_hit'] - m['policy_top1_hit_majority_slot'],
        'value_mae_vs_mean_predictor': m['value_mae'] - m['value_mae_mean_predictor'],
        'adv_mae_vs_zero_predictor': m['adv_mae'] - m['adv_mae_zero_predictor'],
    }
    card = f"""# 模型卡 · teacher_student {out.name}（ADR-137 P-A3 首训）

## 身份

| 项 | 值 |
|---|---|
| 模型 | TeacherStudent 三头（trunk {m['input_dim']}→256→128；value 1 / policy {m['slot_count']} 掩码 softmax / advantage {m['slot_count']}） |
| 角色 | 标签消费验收 + student 基线台（博士侧主训练的本地对照；ADR-137 D-A1） |
| 数据 | {m['data']}（encoder {m['encoder_version']}，engine_rule {m.get('engine_rule_hash') or 'pre-fix'}，target {m.get('policy_target_field', 'policy_target')}，样本 train {m['n_train']} / val {m['n_val']}，弃用 null_slot {meta['skipped_null_slot']} / no_target {meta['skipped_no_target']} / dup {meta['skipped_duplicate']}） |
| 配方 | Adam {args.lr} · batch {args.batch} · epochs {args.epochs} · 按局 holdout {int(args.val_ratio * 100)}%（seed {args.seed}）· 权重 p/v/a = {m['weights']} |
| 参数量 | {param_count:,} |

## holdout 指标（vs 基线）

| 指标 | student | 基线 | 差 |
|---|---|---|---|
| policy top-1 命中 | {m['policy_top1_hit']:.4f} | uniform {m['policy_top1_hit_uniform']:.4f} / 多数槽 {m['policy_top1_hit_majority_slot']:.4f} | {bl_diff['policy_top1_hit_vs_uniform']:+.4f} / {bl_diff['policy_top1_hit_vs_majority']:+.4f} |
| policy KL(t‖s) | {m['policy_kl']:.4f} | — | — |
| value MAE | {m['value_mae']:.4f} | 均值预测 {m['value_mae_mean_predictor']:.4f} | {bl_diff['value_mae_vs_mean_predictor']:+.4f} |
| advantage MAE | {m['adv_mae']:.4f} | 全零 {m['adv_mae_zero_predictor']:.4f} | {bl_diff['adv_mae_vs_zero_predictor']:+.4f} |

## 过程注记

- 训练耗时 {elapsed_s:.0f}s（CPU）。
- teacher 标签质量画像见批次 manifest；τ 阈值未校准（D7），G5 KL 高值样本未隔离——
  首训按「全量记录」口径，阈值校准后续批次回填。
"""
    (out / 'MODEL_CARD.md').write_text(card, encoding='utf-8')


def main():
    ap = argparse.ArgumentParser(description='teacher student 三头训练（ADR-137 P-A3）')
    ap.add_argument('--data-dir', required=True, help='teacher 批次目录（含 teacher_labels.jsonl + manifest）')
    ap.add_argument('--features-field', choices=['features', 'features_observed'], default='features',
                    help='特征字段：features=全知（缺省）；features_observed=观测口径（ADR-179 玩家侧网）')
    ap.add_argument('--policy-target-field',
                    choices=['policy_target', 'strength_policy_target'],
                    default='policy_target',
                    help='策略监督目标：policy_target=风格软标签（缺省）；'
                         'strength_policy_target=ADR-505 §17 棋力软标签（强搜索 q_mean softmax）')
    ap.add_argument('--merge-data-dir', action='append', default=None,
                    help='可选额外 teacher 批次目录（重复传参；按 sample_id 去重、game_id 加前缀）')
    ap.add_argument('--output-dir', required=True)
    ap.add_argument('--epochs', type=int, default=60)
    ap.add_argument('--batch', type=int, default=256)
    ap.add_argument('--lr', type=float, default=1e-3)
    ap.add_argument('--val-ratio', type=float, default=0.1)
    ap.add_argument('--seed', type=int, default=42)
    ap.add_argument('--policy-weight', type=float, default=1.0)
    ap.add_argument('--value-weight', type=float, default=1.0)
    ap.add_argument('--adv-weight', type=float, default=0.5)
    ap.add_argument('--allow-pre-fix', action='store_true',
                    help='允许旧 teacher_label/v2 批（无 engine_rule_hash）作 pre-fix baseline；默认拒绝')
    ap.add_argument('--require-rule-hash', default=None,
                    help='当前源码 engine_rule_hash（self-play --print-engine-rule-hash）；'
                         '校验批次指纹等值，防伤害公式 v2 后旧批混训')
    ap.add_argument('--allow-rule-mismatch', action='store_true',
                    help='显式放行批次指纹与当前源码不一致（不推荐）')
    args = ap.parse_args()
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    train(args)


if __name__ == '__main__':
    main()
