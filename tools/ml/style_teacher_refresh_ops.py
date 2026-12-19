"""ADR-505 风格 teacher 刷新管线的纯 Python 辅助子命令（无 subprocess）。

子命令：
- `merge --out-dir <dir> <run_dir...>`：合并多 seed teacher 轨迹导出（同 seed 目录结构
  `<run_dir>/<style>/teacher_labels.jsonl`），校验 sample_id 去重与 manifest 一致。
- `gate-summary --gate-dir <dir> --student-dir <dir> --merged-dir <dir>
   [--val-ratio 0.25] [--student-seed 42]`：行为闸汇总（离线 O1/O2 + 池队对/镜像队
  G-B + MCTS 参考），写 `gate_summary.json`。
- `game-sanity-summary --game-dir <dir> --seeds <s1,s2>`：同代码 rule 对位
  default vs legacy 胜率汇总 + 配对 McNemar 精确检验。
- `verify-engine --work-dir <dir> --expected <hash>`：校验 work-dir 内所有
  teacher/student/ONNX/advisor_eval manifest 的引擎指纹一致且等于 expected。
- `probe-check --probe <file>`：校验 style_probe 输出 rows/动作 coverage 与 features/oracle_q。
- `write-legacy-weights --out <file>`：写出旧手设原型权重（StyleWeightSet JSON）。

说明：Mimosa Write 闸禁止 Python 源码里的 `subprocess.run(变量)` 形态，因此本文件保持
纯文件 IO；真正的子进程编排由 `scripts/refresh_style_teacher.sh` 负责。
"""

import argparse
import json
import math
import re
from pathlib import Path

STYLES = ['balanced', 'conservative', 'aggressive']
GAME_ID_RE = re.compile(r'"game_id":\s*"([^"]+)"')
LEGACY_PROTOTYPE = {
    'balanced': {'verdict': 0.02, 'ko_now': 0.01, 'safe': 0.0, 'incoming': 0.0,
                 'attack_now': 0.015, 'trade': 0.015, 'ds': 0.01},
    'conservative': {'verdict': 0.03, 'ko_now': 0.01, 'safe': 0.04, 'incoming': -0.03,
                     'attack_now': 0.02, 'trade': 0.03, 'ds': 0.01},
    'aggressive': {'verdict': 0.03, 'ko_now': 0.03, 'safe': 0.0, 'incoming': -0.01,
                   'attack_now': 0.03, 'trade': 0.02, 'ds': 0.04},
}


def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 1.0)
    p = k / n
    den = 1 + z * z / n
    center = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return center - half, center + half


def mcnemar_exact_two_sided(b, c):
    n = b + c
    if n == 0:
        return 1.0
    p = sum(math.comb(n, i) for i in range(0, min(b, c) + 1)) * 2 / (2 ** n)
    return min(1.0, p)


def cmd_merge(args):
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    run_dirs = [Path(p) for p in args.run_dirs]
    for style in STYLES:
        rows = []
        manifests = []
        seen_sample = set()
        for rd in run_dirs:
            sdir = rd / style
            rows_path = sdir / 'teacher_labels.jsonl'
            man_path = sdir / 'teacher_batch_manifest.json'
            if not rows_path.exists() or not man_path.exists():
                raise SystemExit(f'缺少 {style} 导出: {sdir}')
            m = json.loads(man_path.read_text(encoding='utf-8'))
            manifests.append(m)
            n0 = len(rows)
            with rows_path.open(encoding='utf-8') as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    r = json.loads(line)
                    sid = r['sample_id']
                    if sid in seen_sample:
                        raise SystemExit(f'sample_id 重复: {sid} ({rd})')
                    seen_sample.add(sid)
                    rows.append(r)
            if len(rows) - n0 != m['counts']['samples_kept']:
                raise SystemExit(
                    f'{sdir} 行数 {len(rows) - n0} != manifest samples_kept {m["counts"]["samples_kept"]}'
                )
        if not rows:
            raise SystemExit(f'{style} 无样本')
        base = manifests[0]
        for m in manifests[1:]:
            for k in ('engine_git_sha', 'engine_rule_hash', 'rule_table_hash',
                      'encoder_version', 'action_slot_count', 'policy_temperature'):
                if m.get(k) != base.get(k):
                    raise SystemExit(f'{style} manifest 不一致 {k}: {base.get(k)} vs {m.get(k)}')
            if m.get('weights') != base.get('weights'):
                raise SystemExit(f'{style} manifest weights 不一致')
        games = sorted({r['game_id'] for r in rows})
        kept = len(rows)
        ent_sum = 0.0
        cand_sum = 0
        slot_none = 0
        pol_min = pol_max = None
        obs_diff_sum = 0
        for r in rows:
            p = r['policy_target']
            s = sum(p)
            pol_min = s if pol_min is None else min(pol_min, s)
            pol_max = s if pol_max is None else max(pol_max, s)
            ent_sum += -sum(x * math.log(x) for x in p if x > 0)
            cand_sum += len(r['candidates'])
            if any(c.get('slot') is None for c in r['candidates']):
                slot_none += 1
            fo = r.get('features_observed') or []
            obs_diff_sum += sum(1 for a, b in zip(r['features'], fo) if a != b)
        counts = {
            'captured_decision_points': sum(m['counts']['captured_decision_points'] for m in manifests),
            'samples_kept': kept,
            'action_selection_samples': sum(m['counts'].get('action_selection_samples', 0) for m in manifests),
            'forced_switch_samples': sum(m['counts'].get('forced_switch_samples', 0) for m in manifests),
            'skipped_fallback': sum(m['counts'].get('skipped_fallback', 0) for m in manifests),
            'skipped_world_search_failed': sum(m['counts'].get('skipped_world_search_failed', 0) for m in manifests),
            'skipped_no_visibility': sum(m['counts'].get('skipped_no_visibility', 0) for m in manifests),
            'skipped_empty_or_mismatch': sum(m['counts'].get('skipped_empty_or_mismatch', 0) for m in manifests),
            'value_target_fallback_0.5': sum(m['counts'].get('value_target_fallback_0.5', 0) for m in manifests),
            'null_slot_candidates_samples': slot_none,
            'policy_entropy_mean': ent_sum / kept,
            'candidates_mean': cand_sum / kept,
            'policy_sum_min': pol_min,
            'policy_sum_max': pol_max,
            'features_observed_diff_mean': obs_diff_sum / kept,
        }
        manifest = {
            'batch_id': f'style-teacher-traj-{style}-merged-s{base["seed"]}-g{len(games)}-n{kept}',
            'schema_version': base['schema_version'],
            'seed': base['seed'],
            'games': len(games),
            'threads': 1,
            'capture_stride': 0,
            'label_sides': [0, 1],
            'source': 'style_teacher_trajectory',
            'style': style,
            'ratio_real_selfplay': '0:100',
            'engine_git_sha': base['engine_git_sha'],
            'engine_rule_hash': base['engine_rule_hash'],
            'rule_table_hash': base['rule_table_hash'],
            'evaluator_version': base.get('evaluator_version', 'style_teacher_trajectory/v1'),
            'encoder_version': base['encoder_version'],
            'feature_dim': base['feature_dim'],
            'action_slot_count': base['action_slot_count'],
            'embedding': base['embedding'],
            'features_mode': base['features_mode'],
            'filter_policy': base['filter_policy'],
            'policy_temperature': base['policy_temperature'],
            'weights': base['weights'],
            'config': {
                'merged_from': [str(rd) for rd in run_dirs],
                'runs': [
                    {
                        'seed': m['seed'], 'games': m['games'],
                        'samples_kept': m['counts']['samples_kept'],
                        'belief_k': m['config']['belief_k'],
                        'iterations': m['config']['iterations'],
                        'rollout_turns': m['config']['rollout_turns'],
                        'prior': m['config'].get('prior'),
                        'weights_file': m['config'].get('weights_file'),
                        'pairings': m['config'].get('pairings'),
                    }
                    for m in manifests
                ],
            },
            'counts': counts,
            'notes': [
                'ADR-505 风格轨迹 teacher 软标签（style_teacher_refresh_ops merge 生成）。',
                'policy_target=softmax(style_score/T) 仅在合法动作候选上；value_target=世界加权 MCTS 根基线。',
                'features_observed 为主训练特征（观测口径）；features 仅作全知诊断消融。',
            ],
        }
        sdir = out_dir / style
        sdir.mkdir(parents=True, exist_ok=True)
        with (sdir / 'teacher_labels.jsonl').open('w', encoding='utf-8') as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + '\n')
        (sdir / 'teacher_batch_manifest.json').write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(f'[ops] merged {style}: kept={kept} games={len(games)} '
              f'entropy={counts["policy_entropy_mean"]:.3f} slot_none={slot_none}')


def uniform_baselines(teacher_labels_path: Path, val_games):
    top1_vals = []
    kl_vals = []
    with teacher_labels_path.open(encoding='utf-8') as f:
        for line in f:
            m = GAME_ID_RE.search(line[:512])
            if not m or m.group(1) not in val_games:
                continue
            r = json.loads(line)
            p = r['policy_target']
            n = len(p)
            top1_vals.append(1.0 / n)
            entropy = -sum(x * math.log(x) for x in p if x > 0)
            kl_vals.append(math.log(n) - entropy)
    if not top1_vals:
        return None
    return {
        'n': len(top1_vals),
        'uniform_top1': sum(top1_vals) / len(top1_vals),
        'uniform_kl': sum(kl_vals) / len(kl_vals),
    }


def split_val_games(merged_dir: Path, val_ratio: float, seed: int):
    import numpy as np
    path = merged_dir / 'balanced' / 'teacher_labels.jsonl'
    games = set()
    with path.open(encoding='utf-8') as f:
        for line in f:
            m = GAME_ID_RE.search(line[:512])
            if m:
                games.add(m.group(1))
    uniq = sorted(games)
    rng = np.random.default_rng(seed)
    rng.shuffle(uniq)
    n_val = max(1, int(len(uniq) * val_ratio)) if len(uniq) > 1 else 0
    return set(uniq[:n_val])


def cmd_gate_summary(args):
    gate_dir = Path(args.gate_dir)
    student_dir = Path(args.student_dir)
    merged_dir = Path(args.merged_dir)
    val_games = split_val_games(merged_dir, args.val_ratio, args.student_seed)
    offline = {}
    for style in STYLES:
        metrics = json.loads((student_dir / style / 'observed' / 'metrics.json').read_text(encoding='utf-8'))
        base = uniform_baselines(merged_dir / style / 'teacher_labels.jsonl', val_games)
        if base is None:
            raise SystemExit(f'{style} 无法计算 uniform 基线（验证局为空）')
        n_val = int(metrics['n_val'])
        k_hits = round(metrics['policy_top1_hit'] * n_val)
        lo, hi = wilson(k_hits, n_val)
        offline[style] = {
            'top1': metrics['policy_top1_hit'],
            'top1_wilson95': [lo, hi],
            'uniform_top1': base['uniform_top1'],
            'kl': metrics['policy_kl'],
            'uniform_kl': base['uniform_kl'],
            'value_mae': metrics['value_mae'],
            'value_mae_mean': metrics['value_mae_mean_predictor'],
            'O1_pass': lo > base['uniform_top1'],
            'O2_pass': metrics['policy_kl'] < base['uniform_kl'],
        }

    def aggregate(paths):
        agg = {}
        for p in paths:
            if not p.exists():
                continue
            d = json.loads(p.read_text(encoding='utf-8'))
            for row in d.get('summary', []):
                key = f"{row['agent0']}:{row['agent1']}"
                a = agg.setdefault(key, {
                    'games': 0, 'wins0': 0, 'wins1': 0, 'timeouts': 0, 'errors': 0,
                    'student0_decisions': 0, 'student0_fallbacks': 0,
                })
                a['games'] += row['games']
                a['wins0'] += row['agent0_wins']
                a['wins1'] += row['agent1_wins']
                a['timeouts'] += row['timeouts']
                a['errors'] += row['engine_errors']
                st = row.get('agent0_student_policy_stats') or {}
                a['student0_decisions'] += st.get('decisions', 0)
                a['student0_fallbacks'] += st.get('fallbacks', 0)
        return agg

    def pairings_json(agg):
        out = {}
        for key, a in sorted(agg.items()):
            lo, hi = wilson(a['wins0'], max(a['games'], 1))
            out[key] = {
                'games': a['games'], 'wins0': a['wins0'], 'wins1': a['wins1'],
                'win_rate0': a['wins0'] / max(a['games'], 1),
                'wilson95': [lo, hi],
                'timeouts': a['timeouts'], 'errors': a['errors'],
                'student0_fallback_rate': (
                    a['student0_fallbacks'] / a['student0_decisions']
                    if a['student0_decisions'] else 0.0
                ),
            }
        return out

    pool_agg = aggregate(sorted(gate_dir.glob('gate_s20*.json')))
    mirror_agg = aggregate(sorted((gate_dir / 'mirror').glob('mirror_gate_s20*.json')))
    mcts_agg = aggregate(
        sorted(gate_dir.glob('mcts_gate_s20*.json'))
        + sorted(gate_dir.glob('gate_mcts_s20*.json'))
        + sorted((gate_dir / 'mirror').glob('*mcts*s20*.json'))
    )
    pool_p = pairings_json(pool_agg)
    mirror_p = pairings_json(mirror_agg)
    mcts_p = pairings_json(mcts_agg)
    gate = {}
    for style in STYLES:
        key = f'student_{style}:uniform'
        p = pool_p.get(key)
        gb = bool(p and p['win_rate0'] >= 0.55 and p['wilson95'][0] > 0.50)
        validity = bool(p and p['errors'] == 0 and p['timeouts'] == 0
                        and p['student0_fallback_rate'] < 0.01)
        m = mirror_p.get(key)
        mirror_gb = bool(m and m['win_rate0'] >= 0.55 and m['wilson95'][0] > 0.50)
        gate[style] = {
            'pairing': key,
            'games': p['games'] if p else 0,
            'wins': p['wins0'] if p else 0,
            'losses': p['wins1'] if p else 0,
            'win_rate': p['win_rate0'] if p else 0.0,
            'wilson95': p['wilson95'] if p else None,
            'G_B': gb,
            'validity': validity,
            'O1_pass': offline[style]['O1_pass'],
            'O2_pass': offline[style]['O2_pass'],
            'pass': bool(gb and validity and offline[style]['O1_pass'] and offline[style]['O2_pass']),
            'mirror_win_rate': m['win_rate0'] if m else None,
            'mirror_wilson95': m['wilson95'] if m else None,
            'mirror_G_B_robustness': mirror_gb,
        }
    summary = {
        'offline': offline,
        'pairings': pool_p,
        'mirror_pairings': mirror_p,
        'mcts_reference': mcts_p,
        'gate': gate,
        'overall_pass': all(g.get('pass') for g in gate.values()),
    }
    gate_dir.mkdir(parents=True, exist_ok=True)
    (gate_dir / 'gate_summary.json').write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print('[ops] gate offline: ' + ', '.join(
        f'{s} top1={offline[s]["top1"]:.3f}(base {offline[s]["uniform_top1"]:.3f}) '
        f'KL={offline[s]["kl"]:.3f}(base {offline[s]["uniform_kl"]:.3f})'
        for s in STYLES))
    for style in STYLES:
        g = gate[style]
        print(f'[ops] gate {style}: wr={g["win_rate"]:.3f} CI={g["wilson95"]} G_B={g["G_B"]} '
              f'valid={g["validity"]} O1/O2={g["O1_pass"]}/{g["O2_pass"]} pass={g["pass"]}')
    print('[ops] gate mirror robustness: ' + ', '.join(
        f'{s}={gate[s]["mirror_win_rate"]}' for s in STYLES))
    print(f'[ops] gate OVERALL_PASS={summary["overall_pass"]}')


def cmd_game_sanity_summary(args):
    out_dir = Path(args.game_dir)
    seeds = [int(s) for s in args.seeds.split(',') if s.strip()]

    def load(arm):
        rows = {}
        for s in seeds:
            p = out_dir / arm / f'seed{s}.json'
            if p.exists():
                rows[s] = json.loads(p.read_text(encoding='utf-8'))['games']
        return rows

    arms = {'default': load('default'), 'legacy': load('legacy')}
    res = {}
    for arm, data in arms.items():
        total_w = total_n = 0
        per = {}
        for key in ('balanced_vs_rule', 'conservative_vs_rule', 'aggressive_vs_rule'):
            gs = [g for s in seeds for g in data.get(s, []) if g['matchup'] == key]
            w = sum(1 for g in gs if g['winner_role'] == 0)
            n = len(gs)
            total_w += w
            total_n += n
            lo, hi = wilson(w, n)
            per[key] = {'games': n, 'wins': w, 'losses': n - w,
                        'win_rate': w / n if n else 0.0, 'wilson95': [lo, hi]}
        lo, hi = wilson(total_w, total_n)
        res[arm] = {
            'per_pairing': per,
            'total': {'games': total_n, 'wins': total_w, 'losses': total_n - total_w,
                      'win_rate': total_w / total_n if total_n else 0.0,
                      'wilson95': [lo, hi]},
        }
    if arms['default'] and arms['legacy']:
        b = c = 0
        for s in seeds:
            for key in ('balanced_vs_rule', 'conservative_vs_rule', 'aggressive_vs_rule'):
                gd = [g for g in arms['default'].get(s, []) if g['matchup'] == key]
                gl = [g for g in arms['legacy'].get(s, []) if g['matchup'] == key]
                for x, y in zip(gd, gl):
                    xw, yw = x['winner_role'] == 0, y['winner_role'] == 0
                    b += xw and not yw
                    c += (not xw) and yw
        res['paired'] = {
            'legacy_only_wins': b,
            'default_only_wins': c,
            'net_default': c - b,
            'mcnemar_exact_p': mcnemar_exact_two_sided(b, c),
        }
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'summary.json').write_text(
        json.dumps(res, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    for arm in ('default', 'legacy'):
        if res[arm]['total']['games']:
            t = res[arm]['total']
            print(f'[ops] game sanity {arm}: {t["wins"]}:{t["losses"]} '
                  f'wr={t["win_rate"]:.4f} CI={t["wilson95"]}')
    if 'paired' in res:
        print(f'[ops] game sanity paired default vs legacy: {res["paired"]}')


def cmd_verify_engine(args):
    work_dir = Path(args.work_dir)
    hashes = {}

    def add(path: Path, value):
        if value:
            hashes.setdefault(str(path), set()).add(str(value))

    for p in sorted(work_dir.glob('teacher_traj_v1/**/teacher_batch_manifest.json')):
        m = json.loads(p.read_text(encoding='utf-8'))
        add(p, m.get('engine_rule_hash'))
    for p in sorted(work_dir.glob('students_v1/*/observed/metrics.json')):
        m = json.loads(p.read_text(encoding='utf-8'))
        add(p, m.get('engine_rule_hash'))
    for p in sorted(work_dir.glob('students_v1/*/observed/policy_net.model_card.json')):
        m = json.loads(p.read_text(encoding='utf-8'))
        add(p, m.get('engine_rule_hash'))
    for p in sorted(work_dir.glob('calibration_v1/**/advisor_eval_*.json')):
        try:
            m = json.loads(p.read_text(encoding='utf-8')).get('manifest', {})
        except Exception:
            continue
        add(p, m.get('engine_source_hash'))
    for p in sorted(work_dir.glob('calibration_v1/**/advisor_frozen_*.json')):
        try:
            m = json.loads(p.read_text(encoding='utf-8')).get('meta', {})
        except Exception:
            continue
        add(p, m.get('engine_source_hash'))
    bad = {k: sorted(v) for k, v in hashes.items()
           if len(v) != 1 or next(iter(v)) != args.expected}
    if bad:
        details = '\n'.join(f'  {k}: {v}' for k, v in sorted(bad.items())[:20])
        raise SystemExit(f'引擎指纹不一致（expect {args.expected}）：\n{details}')
    if not hashes:
        raise SystemExit(f'{work_dir} 下没有任何可校验的 manifest')
    print(f'[ops] engine hash OK: {args.expected}（{len(hashes)} 个 manifest 全部一致）')


def cmd_probe_check(args):
    for p in args.probe:
        d = json.loads(Path(p).read_text(encoding='utf-8'))
        rows = d.get('rows', [])
        acts = [a for r in rows for a in r.get('actions', [])]
        okf = sum(a.get('profile_features') is not None for a in acts)
        oko = sum(a.get('oracle_q') is not None for a in acts)
        print(f'[ops] probe {p}: rows={len(rows)} actions={len(acts)} '
              f'features={okf} oracle_q={oko} skipped={len(d.get("skipped", []))}')
        if not rows or okf != len(acts) or oko != len(acts):
            raise SystemExit(f'style_probe 输出覆盖不完整: {p}')


def cmd_write_legacy_weights(args):
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(LEGACY_PROTOTYPE, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'[ops] wrote legacy weights: {out}')


def main():
    ap = argparse.ArgumentParser(description='ADR-505 刷新管线纯 Python 辅助子命令')
    sub = ap.add_subparsers(dest='cmd', required=True)

    p = sub.add_parser('merge')
    p.add_argument('--out-dir', required=True)
    p.add_argument('run_dirs', nargs='+')
    p.set_defaults(func=cmd_merge)

    p = sub.add_parser('gate-summary')
    p.add_argument('--gate-dir', required=True)
    p.add_argument('--student-dir', required=True)
    p.add_argument('--merged-dir', required=True)
    p.add_argument('--val-ratio', type=float, default=0.25)
    p.add_argument('--student-seed', type=int, default=42)
    p.set_defaults(func=cmd_gate_summary)

    p = sub.add_parser('game-sanity-summary')
    p.add_argument('--game-dir', required=True)
    p.add_argument('--seeds', required=True)
    p.set_defaults(func=cmd_game_sanity_summary)

    p = sub.add_parser('verify-engine')
    p.add_argument('--work-dir', required=True)
    p.add_argument('--expected', required=True)
    p.set_defaults(func=cmd_verify_engine)

    p = sub.add_parser('probe-check')
    p.add_argument('--probe', nargs='+', required=True)
    p.set_defaults(func=cmd_probe_check)

    p = sub.add_parser('write-legacy-weights')
    p.add_argument('--out', required=True)
    p.set_defaults(func=cmd_write_legacy_weights)

    args = ap.parse_args()
    args.func(args)


if __name__ == '__main__':
    main()
