"""对比三种位置标定策略相对标定的重建漂移（像素）。

策略:
  S1 当前 side-origin: 左半以左上角(0,0)为原点、右半以右上角(1,0)为原点, 存中心(cx,cy),
     平均后 left = sideLeft ? cx-w/2 : 1-cx-w/2; top = cy-h/2。
  S2 直接平均: 直接平均 left_ratio/top_ratio, 重建即 avg(left)/avg(top)。
  S3 顶部中心统一原点: 以屏幕顶部中心(0.5,0)为统一原点, cx=(left+w/2)-0.5, cy=top+h/2,
     平均后 left = cx+0.5-w/2; top = cy-h/2。

验证: 线性原点变换与"平均"可交换, 故三者在数学上等价 -> 重建漂移应一致(浮点误差级)。
横幅(name 含'横幅')取最大尺寸而非平均, 不计入本精度对比(其误差为故意)。

用法: python tools/compare_origin_strategies.py
"""
import json
import glob
import math
import os
import re

BASE = 'assets/config/'
PAT = re.compile(r'regions_pc_(\d+_\d+)\((\d+)x(\d+)\)')


def is_banner(reg: dict) -> bool:
    return '横幅' in (reg.get('name') or '')


def main() -> None:
    files = sorted(glob.glob(os.path.join(BASE, 'regions_pc_*.json')))
    fam_files: dict[str, list[tuple[str, int, int]]] = {}
    for f in files:
        m = PAT.search(f)
        if not m:
            continue
        fam_files.setdefault(m.group(1), []).append(
            (f, int(m.group(2)), int(m.group(3)))
        )

    drift: dict[str, list[float]] = {
        'S1_side_origin': [],
        'S2_direct': [],
        'S3_topcenter': [],
    }
    per_fam_max: dict[str, float] = {}

    for fam, lst in fam_files.items():
        samples = []
        for f, W, H in lst:
            d = json.load(open(f, encoding='utf-8'))
            samples.append((W, H, d.get('regions', {})))
        keys: set[str] = set()
        for _, _, regs in samples:
            keys.update(regs.keys())

        fam_max = 0.0
        for k in sorted(keys):
            present = [
                (W, H, regs[k])
                for W, H, regs in samples
                if isinstance(regs.get(k), dict)
            ]
            if not present or is_banner(present[0][2]):
                continue
            data = []
            for W, H, reg in present:
                l = float(reg['left_ratio'])
                t = float(reg['top_ratio'])
                w = float(reg['width_ratio'])
                h = float(reg['height_ratio'])
                side_left = (l + w / 2) < 0.5
                data.append((W, H, l, t, w, h, side_left))
            n = len(data)
            aw = sum(d[4] for d in data) / n
            ah = sum(d[5] for d in data) / n
            # S1: side-origin 中心平均
            s1cx = sum((d[2] + d[4] / 2) if d[6] else (1 - (d[2] + d[4] / 2))
                       for d in data) / n
            s1cy = sum(d[3] + d[5] / 2 for d in data) / n
            # S2: 直接平均 left/top
            s2l = sum(d[2] for d in data) / n
            s2t = sum(d[3] for d in data) / n
            # S3: 顶部中心统一原点中心平均
            s3cx = sum((d[2] + d[4] / 2) - 0.5 for d in data) / n
            s3cy = sum(d[3] + d[5] / 2 for d in data) / n

            for W, H, l, t, w, h, sl in data:
                l1 = (s1cx - aw / 2) if sl else (1 - s1cx - aw / 2)
                t1 = s1cy - ah / 2
                l2, t2 = s2l, s2t
                l3 = s3cx + 0.5 - aw / 2
                t3 = s3cy - ah / 2
                for name, (lr, tr) in (
                    ('S1_side_origin', (l1, t1)),
                    ('S2_direct', (l2, t2)),
                    ('S3_topcenter', (l3, t3)),
                ):
                    dx = (lr - l) * W
                    dy = (tr - t) * H
                    drift[name].append(math.hypot(dx, dy))
                # 用 S1 代表记录每家族最大漂移
                dx1 = (l1 - l) * W
                dy1 = (t1 - t) * H
                fam_max = max(fam_max, math.hypot(dx1, dy1))
        per_fam_max[fam] = fam_max

    def stats(vals: list[float]) -> tuple[float, float]:
        return (sum(vals) / len(vals) if vals else 0.0,
                max(vals) if vals else 0.0)

    print('=' * 70)
    print('位置标定策略重建漂移对比 (像素, PC 各家族非横幅区域)')
    print('=' * 70)
    print(f'{"策略":16s} {"均值漂移":>12s} {"最大漂移":>12s}')
    for name in ('S1_side_origin', 'S2_direct', 'S3_topcenter'):
        m_, mx = stats(drift[name])
        print(f'{name:16s} {m_:12.3f} {mx:12.3f}')

    print('-' * 70)
    print('每家族最大漂移 (S1 代表):')
    for fam in sorted(per_fam_max):
        print(f'  family {fam:6s}  max = {per_fam_max[fam]:.3f} px')

    # 三策略一致性检查
    print('-' * 70)
    max_diff = 0.0
    n = min(len(drift[a]) for a in drift)
    for i in range(n):
        max_diff = max(max_diff,
                        abs(drift['S1_side_origin'][i] - drift['S2_direct'][i]),
                        abs(drift['S1_side_origin'][i] - drift['S3_topcenter'][i]))
    print(f'三策略逐样本最大差异 = {max_diff:.2e} px (应≈0 -> 原点选择不影响精度)')


if __name__ == '__main__':
    main()
