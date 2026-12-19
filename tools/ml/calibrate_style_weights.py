"""ADR-505 风格画像权重校准（符号/正则约束 + 可选外部验证）。

实际实现效果：
- 输入 = `style_probe` 输出 JSON（`rows[].actions[]` 带 `profile_features` + `oracle_q`；
  `rows[].oracle` 带 `best_q`/`best_action_id`），支持多个训练 seed + 可选独立外部验证 seed。
- 口径与 `self-play::style_policy::style_score_with_weights` 一致：
  `q_base`（balanced=mean / conservative=cvar_low / aggressive=cvar_high）+
  `w·profile_features`；profile_features 缺失回退 q.mean；合法动作 argmax（同分按 q_mean
  再按原序，对齐 StyleAgent/teacher）。
- 约束校准（v3）：`verdict/ko_now/safe/attack_now/trade/ds ∈ [0, +grid_max]`、
  `incoming ∈ [-grid_max, 0]`；正则 `mean_regret + λ·Σ(w − legacy_prototype)²`；
  λ 由训练集 5-fold 按局 CV 选择；外部 seed 只评估（不参与 λ/拟合）。
- 输出：`style_weight_calibration.json`（全 λ 结果、5-fold、跨 seed、外评、稳定性、
  legacy_prototype 对比）、`style_weights_calibrated.json`（选定 λ 权重，可直接注入
  `style_cross_play --weights` / `StyleWeightSet` 格式）。
- 目标 = 最小化 oracle regret（mean_regret；oracle 为强搜索代理非绝对真值，L1-019）。
"""

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

FEATURES = ['verdict', 'ko_now', 'safe', 'incoming', 'attack_now', 'trade', 'ds']
STYLES = ['balanced', 'conservative', 'aggressive']
SIGNS = {
    'verdict': 1, 'ko_now': 1, 'safe': 1, 'attack_now': 1, 'trade': 1, 'ds': 1,
    'incoming': -1,
}
# 旧手设原型（ADR-505 §4–§12 历史锚；仅作正则锚与对照，不再作为运行时默认）。
LEGACY_PROTOTYPE = {
    'balanced': {'verdict': 0.02, 'ko_now': 0.01, 'safe': 0.0, 'incoming': 0.0,
                 'attack_now': 0.015, 'trade': 0.015, 'ds': 0.01},
    'conservative': {'verdict': 0.03, 'ko_now': 0.01, 'safe': 0.04, 'incoming': -0.03,
                     'attack_now': 0.02, 'trade': 0.03, 'ds': 0.01},
    'aggressive': {'verdict': 0.03, 'ko_now': 0.03, 'safe': 0.0, 'incoming': -0.01,
                   'attack_now': 0.03, 'trade': 0.02, 'ds': 0.04},
}
DEFAULT_LAMBDAS = [0.0, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5]


def load_rows(paths):
    rows = []
    for p in paths:
        d = json.loads(Path(p).read_text(encoding='utf-8'))
        for r in d.get('rows', []):
            oracle = r.get('oracle') or {}
            if oracle.get('best_q') is None:
                continue
            acts = [a for a in r['actions'] if a.get('oracle_q') is not None]
            if not acts:
                continue
            rows.append({
                'source': str(p),
                'id': r.get('id'),
                'game_id': r.get('game_id'),
                'kind': r.get('kind'),
                'best_q': float(oracle['best_q']),
                'best_action_id': oracle.get('best_action_id'),
                'actions': acts,
            })
    if not rows:
        raise SystemExit('无可用决策点（probe 文件为空或缺 oracle_q）')
    return rows


def build_arrays(rows, style):
    """按 rows 对齐的 numpy 数组；返回 dict 便于子集切片。"""
    max_actions = max(len(r['actions']) for r in rows)
    n = len(rows)
    qbase = np.zeros((n, max_actions), dtype=np.float64)
    mean_arr = np.zeros((n, max_actions), dtype=np.float64)
    oq = np.full((n, max_actions), -1e9, dtype=np.float64)
    feat = np.zeros((n, max_actions, len(FEATURES)), dtype=np.float64)
    mask = np.zeros((n, max_actions), dtype=bool)
    has_feat = np.zeros((n, max_actions), dtype=bool)
    switch = np.zeros((n, max_actions), dtype=bool)
    best_q = np.zeros(n, dtype=np.float64)
    for i, r in enumerate(rows):
        best_q[i] = r['best_q']
        for j, a in enumerate(r['actions']):
            mask[i, j] = True
            mean = a.get('mean')
            low = a.get('cvar_low')
            high = a.get('cvar_high')
            mean = 0.0 if mean is None else float(mean)
            low = mean if low is None else float(low)
            high = mean if high is None else float(high)
            mean_arr[i, j] = mean
            qbase[i, j] = mean if style == 'balanced' else (low if style == 'conservative' else high)
            oq[i, j] = float(a['oracle_q'])
            pf = a.get('profile_features')
            if pf is not None:
                has_feat[i, j] = True
                for k, f in enumerate(FEATURES):
                    feat[i, j, k] = float(pf.get(f, 0.0))
            switch[i, j] = bool(a.get('is_switch'))
    return {
        'qbase': qbase, 'mean': mean_arr, 'oq': oq, 'feat': feat, 'mask': mask,
        'has_feat': has_feat, 'switch': switch, 'best_q': best_q,
    }


def eval_weights(arr, w):
    score = arr['qbase'] + arr['feat'] @ np.array([w[f] for f in FEATURES], dtype=np.float64)
    score = np.where(arr['has_feat'], score, arr['mean'])
    score = np.where(arr['mask'], score, -1e18)
    max_score = score.max(axis=1, keepdims=True)
    tied = score == max_score
    idx_first = np.argmax(score, axis=1)
    idx_mean = np.argmax(np.where(tied, arr['mean'], -1e18), axis=1)
    idx = np.where(tied.sum(axis=1) > 1, idx_mean, idx_first)
    rows_idx = np.arange(len(idx))
    chosen_q = arr['oq'][rows_idx, idx]
    regret = np.maximum(0.0, arr['best_q'] - chosen_q)
    n = len(idx)
    return {
        'n': int(n),
        'mean_regret': float(regret.mean()),
        'top1': float((np.abs(chosen_q - arr['best_q']) <= 1e-12).mean()),
        'switch_rate': float(arr['switch'][rows_idx, idx].mean()),
    }


def fold_by_game(rows, k):
    games = sorted({r['game_id'] for r in rows})
    if not games:
        return []
    k = min(k, len(games))
    folds = [[] for _ in range(k)]
    for i, g in enumerate(games):
        folds[i % k].append(g)
    out = []
    for test_games in folds:
        test_set = set(test_games)
        out.append((
            [r for r in rows if r['game_id'] not in test_set],
            [r for r in rows if r['game_id'] in test_set],
        ))
    return out


def make_grids(grid_max=0.10, step=0.005):
    n = int(round(grid_max / step))
    vals = [round(-grid_max + step * i, 4) for i in range(2 * n + 1)]
    return {
        f: [v for v in vals if (v >= 0 if SIGNS[f] > 0 else v <= 0)]
        for f in FEATURES
    }


def objective(m, w, proto, lam):
    dist2 = sum((w[f] - proto[f]) ** 2 for f in FEATURES)
    return (m['mean_regret'] + lam * dist2, -m['top1'], sum(abs(v) for v in w.values()))


def fit_constrained(arr, style, lam, grids, restarts=10, seed=0):
    proto = LEGACY_PROTOTYPE[style]
    rng = np.random.default_rng(seed)
    starts = [dict(proto), {f: 0.0 for f in FEATURES}]
    for _ in range(restarts):
        starts.append({f: float(rng.choice(grids[f])) for f in FEATURES})
    best_w = None
    best_key = None
    for w0 in starts:
        w = {f: float(w0[f]) for f in FEATURES}
        cur = eval_weights(arr, w)
        cur_key = objective(cur, w, proto, lam)
        for _sweep in range(8):
            improved = False
            for f in FEATURES:
                base = w[f]
                best_val = base
                best_key_f = cur_key
                best_metrics_f = cur
                for v in grids[f]:
                    if v == base:
                        continue
                    w[f] = v
                    m = eval_weights(arr, w)
                    k = objective(m, w, proto, lam)
                    if k < best_key_f:
                        best_key_f = k
                        best_metrics_f = m
                        best_val = v
                w[f] = best_val
                if best_val != base:
                    improved = True
                    cur = best_metrics_f
                    cur_key = best_key_f
            if not improved:
                break
        if best_key is None or cur_key < best_key:
            best_key = cur_key
            best_w = dict(w)
    return best_w, eval_weights(arr, best_w)


def calibrate(rows_by_seed, external_rows=None, lambdas=None, grid_max=0.10):
    lambdas = lambdas or DEFAULT_LAMBDAS
    grids = make_grids(grid_max)
    pooled = [r for s in sorted(rows_by_seed) for r in rows_by_seed[s]]
    out = {
        'schema': 'style_weight_calibration/v3',
        'constraints': {
            'signs': SIGNS, 'grid_max': grid_max, 'grid_step': 0.005,
            'regularization': 'lam * sum_j (w_j - legacy_prototype_j)^2; lam by 5-fold CV on train',
            'lambdas_tested': lambdas,
        },
        'train_seeds': {
            str(s): {'n_decisions': len(rows), 'n_games': len({r['game_id'] for r in rows})}
            for s, rows in rows_by_seed.items()
        },
        'external': None,
        'styles': {},
    }
    if external_rows is not None:
        out['external'] = {
            'n_decisions': len(external_rows),
            'n_games': len({r['game_id'] for r in external_rows}),
        }
    for style in STYLES:
        arr_all = build_arrays(pooled, style)
        arr_ext = build_arrays(external_rows, style) if external_rows else None
        proto_metrics = eval_weights(arr_all, LEGACY_PROTOTYPE[style])
        lam_reports = {}
        for lam in lambdas:
            w_fit, m_fit = fit_constrained(arr_all, style, lam, grids, seed=42)
            folds = fold_by_game(pooled, 5)
            n_cv = 0
            reg_sum = top_sum = sw_sum = 0.0
            fold_weights = []
            for fi, (tr, te) in enumerate(folds):
                if not tr or not te:
                    continue
                wf, _ = fit_constrained(build_arrays(tr, style), style, lam, grids, seed=100 + fi)
                mte = eval_weights(build_arrays(te, style), wf)
                fold_weights.append(wf)
                n_cv += mte['n']
                reg_sum += mte['mean_regret'] * mte['n']
                top_sum += mte['top1'] * mte['n']
                sw_sum += mte['switch_rate'] * mte['n']
            cv = {
                'n': n_cv,
                'mean_regret': reg_sum / max(n_cv, 1),
                'top1': top_sum / max(n_cv, 1),
                'switch_rate': sw_sum / max(n_cv, 1),
            }
            cross = {}
            if len(rows_by_seed) >= 2:
                for tr_s in sorted(rows_by_seed):
                    te_rows = [r for s in rows_by_seed if s != tr_s for r in rows_by_seed[s]]
                    wc, mtr = fit_constrained(
                        build_arrays(rows_by_seed[tr_s], style), style, lam, grids,
                        seed=200 + int(tr_s),
                    )
                    cross[f'train_s{tr_s}'] = {
                        'weights': wc,
                        'train_metrics': mtr,
                        'test_metrics': eval_weights(build_arrays(te_rows, style), wc),
                    }
            external = None
            if arr_ext is not None:
                external = {
                    'legacy_prototype': eval_weights(arr_ext, LEGACY_PROTOTYPE[style]),
                    'constrained_fit': eval_weights(arr_ext, w_fit),
                    'fold_weights': [eval_weights(arr_ext, wf) for wf in fold_weights],
                }
            lam_reports[str(lam)] = {
                'weights': w_fit,
                'in_sample': m_fit,
                'cv5_heldout': cv,
                'cross_seed': cross,
                'fold_weights': fold_weights,
                'external': external,
            }
        best_lam = min(
            lambdas,
            key=lambda l: (lam_reports[str(l)]['cv5_heldout']['mean_regret'], -l),
        )
        best = lam_reports[str(best_lam)]
        fold_w = best['fold_weights']
        stability = {}
        for f in FEATURES:
            vals = [w[f] for w in fold_w] or [best['weights'][f]]
            stability[f] = {
                'min': min(vals), 'max': max(vals),
                'mean': sum(vals) / len(vals), 'std': float(np.std(vals)),
            }
        out['styles'][style] = {
            'legacy_prototype_train': proto_metrics,
            'selected_lambda': best_lam,
            'selected_weights': best['weights'],
            'selected_in_sample': best['in_sample'],
            'selected_cv5_heldout': best['cv5_heldout'],
            'selected_cross_seed': best['cross_seed'],
            'selected_external': best['external'],
            'weight_stability_folds': stability,
            'lambdas': lam_reports,
        }
    return out


def main():
    ap = argparse.ArgumentParser(description='ADR-505 风格权重约束校准（v3）')
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--train', nargs='+', required=True,
                    help='训练用 style_probe JSON（可多个 seed，文件名含 seed<数字>）')
    ap.add_argument('--external', nargs='*', default=[],
                    help='可选独立外部验证 style_probe JSON（不参与拟合/选 λ）')
    ap.add_argument('--grid-max', type=float, default=0.10)
    ap.add_argument('--lambdas', default=','.join(str(x) for x in DEFAULT_LAMBDAS))
    args = ap.parse_args()
    lambdas = [float(x) for x in args.lambdas.split(',') if x.strip()]
    train_rows = {}
    for p in args.train:
        seed = Path(p).stem.split('seed')[-1]
        train_rows[seed] = load_rows([p])
    external_rows = []
    for p in args.external:
        external_rows.extend(load_rows([p]))
    out = calibrate(train_rows, external_rows or None, lambdas=lambdas, grid_max=args.grid_max)
    weights = {s: out['styles'][s]['selected_weights'] for s in STYLES}
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'style_weight_calibration.json').write_text(
        json.dumps(out, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    (out_dir / 'style_weights_calibrated.json').write_text(
        json.dumps(weights, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    for style in STYLES:
        v = out['styles'][style]
        print(f'[{style}] lambda={v["selected_lambda"]} '
              f'cv5={v["selected_cv5_heldout"]["mean_regret"]:.5f} '
              f'in_sample={v["selected_in_sample"]["mean_regret"]:.5f} '
              f'legacy_train={v["legacy_prototype_train"]["mean_regret"]:.5f}')
        print(f'  weights={v["selected_weights"]}')
        if v['selected_external']:
            print(f'  external: legacy={v["selected_external"]["legacy_prototype"]["mean_regret"]:.5f} '
                  f'constrained={v["selected_external"]["constrained_fit"]["mean_regret"]:.5f}')
    print(f'[calibrate] out={out_dir / "style_weight_calibration.json"}')


if __name__ == '__main__':
    main()
