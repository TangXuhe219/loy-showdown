"""teacher 双批对照（ADR-175 P2 验证）：ValueNet 标签批 vs rollout 标签批。

实际实现效果：
- 读两个批次目录（`teacher_labels.jsonl` 或分片 `shard*.labels.jsonl`——主批运行中
  也可比，只取已落盘的完整局行），按 **(game序号, decision_idx, root_side_idx)** 匹配
  同决策点（`sample_id` 含运行时 engine_git_sha，跨批不可靠，故不用；game_id 的
  batch 前缀也会剥离——同 seed 同 gi 的对局逐字节同 RNG，天然可配对）。
- 报告三块：
  1. **value**：MAE / 相关 / 平均偏差（value_target 口径差）；
  2. **policy**：逐点 TV 距离（0.5Σ|p−q|，槽位对齐——build_raw 裁剪只依赖状态，
     两批候选动作集合同序）/ top-1 一致率；
  3. **advantage**：逐槽 MAE（候选槽内）；
  另按早中晚（turn_no ≤6 / 7~12 / ≥13）分桶。
- 覆盖面：两批匹配到的决策点数、各自总行数、未匹配比例（主批进行中时如实报告）。
- 阈值判断不内嵌（P2 协议：对照读数交 ADR §六 判定），脚本只出数。

用法：
    python tools/ml/compare_teacher_batches.py \
        --rollout-dir tools/ml/training_data/teacher_p1_formal_t6_20261021 \
        --valuenet-dir tools/ml/training_data/teacher_p2_valuenet_20261021

分层：Python 工具层，依赖 numpy。
"""

import argparse
import json
import re
from pathlib import Path

import numpy as np


def load_rows(batch_dir: Path):
    """读批次标签行（合并文件优先，回退分片）。返回 {key: row}。"""
    merged = batch_dir / 'teacher_labels.jsonl'
    paths = [merged] if merged.exists() else sorted(batch_dir.glob('shard*.labels.jsonl'))
    if not paths:
        raise SystemExit(f'无标签文件: {batch_dir}')
    rows = {}
    total = 0
    for p in paths:
        with p.open(encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                total += 1
                gi = re.search(r'game_(\d+)', r['game_id'])
                if not gi:
                    continue
                key = (int(gi.group(1)), int(r['decision_idx']), int(r['root_side_idx']))
                rows[key] = r
    return rows, total


def policy_tv(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.abs(a - b).sum() * 0.5)


def bucket_of(turn: int) -> str:
    return 'early(≤6)' if turn <= 6 else ('mid(7-12)' if turn <= 12 else 'late(≥13)')


def main():
    ap = argparse.ArgumentParser(description='teacher 双批对照（ADR-175 P2）')
    ap.add_argument('--rollout-dir', required=True)
    ap.add_argument('--valuenet-dir', required=True)
    args = ap.parse_args()

    roll, roll_total = load_rows(Path(args.rollout_dir))
    vn, vn_total = load_rows(Path(args.valuenet_dir))
    keys = sorted(set(roll) & set(vn))
    print(f'rollout 批行 {roll_total}（唯一决策点 {len(roll)}）· valuenet 批行 {vn_total}（{len(vn)}）· 匹配 {len(keys)}')
    if not keys:
        raise SystemExit('零匹配：确认两批同 seed 且 rollout 批已落盘对应局')

    v_diff, tvs, top1_hit, adv_diffs = [], [], 0, []
    by_bucket = {}
    for k in keys:
        a, b = roll[k], vn[k]
        turn = int(a.get('turn_no', 0))
        v_diff.append(float(b['value_target']) - float(a['value_target']))
        pa = np.array(a['policy_target'], dtype=np.float64)
        pb = np.array(b['policy_target'], dtype=np.float64)
        tv = policy_tv(pa, pb)
        tvs.append(tv)
        if int(np.argmax(pa)) == int(np.argmax(pb)):
            top1_hit += 1
        # advantage：候选槽位对齐（两批 candidates 同序同集，build_raw 裁剪只依赖状态）
        slots_a = [c['slot'] for c in a['candidates']]
        slots_b = [c['slot'] for c in b['candidates']]
        if slots_a == slots_b:
            adv_diffs.extend(
                (np.array(b['advantage'], dtype=np.float64) - np.array(a['advantage'], dtype=np.float64)).tolist()
            )
        bk = bucket_of(turn)
        d = by_bucket.setdefault(bk, {'n': 0, 'v': [], 'tv': []})
        d['n'] += 1
        d['v'].append(float(b['value_target']) - float(a['value_target']))
        d['tv'].append(tv)

    v = np.array(v_diff)
    tv_arr = np.array(tvs)
    print()
    print('== value_target（valuenet − rollout）==')
    print(f'  MAE {np.abs(v).mean():.4f} · 相关 {np.corrcoef([float(roll[k]["value_target"]) for k in keys], [float(vn[k]["value_target"]) for k in keys])[0,1]:.4f} · 平均偏差 {v.mean():+.4f} · std {v.std():.4f}')
    print('== policy_target ==')
    print(f'  TV 均值 {tv_arr.mean():.4f} · 中位 {np.median(tv_arr):.4f} · p95 {np.percentile(tv_arr,95):.4f} · top-1 一致率 {top1_hit/len(keys):.4f}')
    if adv_diffs:
        adv = np.array(adv_diffs)
        print('== advantage（候选槽内逐槽差）==')
        print(f'  MAE {np.abs(adv).mean():.4f} · 平均偏差 {adv.mean():+.4f}')
    print('== 分桶（turn_no）==')
    for bk in ('early(≤6)', 'mid(7-12)', 'late(≥13)'):
        d = by_bucket.get(bk)
        if not d:
            continue
        vv, tt = np.array(d['v']), np.array(d['tv'])
        print(f'  {bk}: n={d["n"]} · value MAE {np.abs(vv).mean():.4f} · TV 均值 {tt.mean():.4f}')

    # G4 双臂（valuenet 批 manifest，若有）
    mpath = Path(args.valuenet_dir) / 'teacher_batch_manifest.json'
    if mpath.exists():
        m = json.loads(mpath.read_text(encoding='utf-8'))
        g5p = m.get('g5_prime') or {}
        print('== valuenet 批 G4 双臂（manifest.g5_prime）==')
        print(f'  {json.dumps(g5p, ensure_ascii=False)}')


if __name__ == '__main__':
    main()
