"""G4 双臂偏差阈值校准（ADR-175 §五/§六，D7 纪律）。

实际实现效果：
- 读 ValueNet 口径 teacher 批（合并 `teacher_labels.jsonl` 或进行中的分片
  `shard*.labels.jsonl`），收集 `quality.dual_arm_gap`（G4 双臂对照抽样点）分布；
- 输出分布统计 + **τ_dual 候选值**（p95 / p99 / 2×mean / mean+3σ）供拍板回填
  `TeacherLabelConfig.tau_dual`——超限样本按 schema §G4 quarantine；
- 只出数不改配置（阈值拍板后手工/配置回填，禁静默生效，L1-019）。

用法：
    python tools/ml/calibrate_g4_threshold.py --batch-dir tools/ml/training_data/teacher_p2_valuenet_t6_20261021

分层：Python 工具层，依赖 numpy。
"""

import argparse
import glob
import json
from pathlib import Path

import numpy as np


def load_gaps(batch_dir: Path):
    merged = batch_dir / 'teacher_labels.jsonl'
    paths = [merged] if merged.exists() else sorted(batch_dir.glob('shard*.labels.jsonl'))
    if not paths:
        raise SystemExit(f'无标签文件: {batch_dir}')
    gaps = []
    for p in paths:
        with p.open(encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                g = (r.get('quality') or {}).get('dual_arm_gap')
                if g is not None:
                    gaps.append(float(g))
    return np.array(gaps)


def main():
    ap = argparse.ArgumentParser(description='G4 双臂偏差阈值校准（ADR-175）')
    ap.add_argument('--batch-dir', required=True)
    args = ap.parse_args()
    gaps = load_gaps(Path(args.batch_dir))
    if gaps.size == 0:
        raise SystemExit('无 dual_arm_gap 抽样点（确认批为 ValueNet 口径且 dual_arm_permille > 0）')
    mean, std = float(gaps.mean()), float(gaps.std())
    print(f'G4 dual_arm_gap 分布：n={gaps.size} · mean {mean:.4f} · std {std:.4f} · max {gaps.max():.4f}')
    for q in (50, 90, 95, 99):
        print(f'  p{q} {np.percentile(gaps, q):.4f}')
    print('== τ_dual 候选（拍板后回填 TeacherLabelConfig.tau_dual）==')
    print(f'  p95      = {np.percentile(gaps, 95):.4f}')
    print(f'  p99      = {np.percentile(gaps, 99):.4f}')
    print(f'  2×mean   = {2 * mean:.4f}')
    print(f'  mean+3σ  = {mean + 3 * std:.4f}')
    # 批清单指纹信息（若有）
    mp = Path(args.batch_dir) / 'teacher_batch_manifest.json'
    if mp.exists():
        m = json.loads(mp.read_text(encoding='utf-8'))
        g5p = m.get('g5_prime') or {}
        print(f'批 manifest.g5_prime：{json.dumps(g5p, ensure_ascii=False)}')


if __name__ == '__main__':
    main()
