"""对比「平局平均(旧)」vs「逐轴线性模型(新)」的重建漂移（像素）。

覆盖所有标定族（PC + 移动），含用户新补充的 mobile_2_17(2340x1080)。

三栏含义：
  flat_max       : 旧模型(族内平局平均)在各标定分辨率上的最大位置漂移(像素)。
  linear@标定   : 新模型在**标定分辨率**求值(拟合线必过样本点)的最大漂移(应≈0 → 精确匹配优先)。
  flat-vs-linear : ≥2 样本族, 在族内中点分辨率, 平局平均相对线性(响应式)模型的偏差(像素)
                  = 新模型为「无精确标定的设备」省下的误差(精度增益)。

横幅(name 含'横幅')取最大尺寸, 为故意误差, 不计入位置精度对比。
用法: python tools/compare_precision_models.py
"""
import json
import glob
import math
import os
import re

BASE = 'assets/config/'
PAT = re.compile(r'regions_(pc|mobile)_(\d+_\d+)\((\d+)x(\d+)\)')


def is_banner(reg: dict) -> bool:
    return '横幅' in (reg.get('name') or '')


def _fit1d(xs, ys):
    """1D 仿射最小二乘 y=a+b*x。n==1 退化为比例; x 恒定 b=0。"""
    n = len(xs)
    if n == 1:
        x = xs[0]
        return (0.0, (ys[0] / x) if x != 0 else 0.0)
    sx = sy = sxx = sxy = 0.0
    for i in range(n):
        sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i]
    denom = n * sxx - sx * sx
    if abs(denom) < 1e-9:
        return (sy / n, 0.0)
    b = (n * sxy - sx * sy) / denom
    a = (sy - b * sx) / n
    return (a, b)


def main() -> None:
    files = sorted(glob.glob(os.path.join(BASE, 'regions_*.json')))
    fam_files: dict[str, list[tuple[str, int, int]]] = {}
    for f in files:
        m = PAT.search(f)
        if not m:
            continue
        key = f'{m.group(1)}_{m.group(2)}'
        fam_files.setdefault(key, []).append((f, int(m.group(3)), int(m.group(4))))

    print('=' * 78)
    print('平局平均(旧) vs 逐轴线性模型(新) 重建漂移对比 (像素, 非横幅区域)')
    print('=' * 78)
    print(f'{"家族":14s} {"样本":>4s} {"flat_max":>10s} {"linear@标定":>14s} {"flat-vs-linear":>16s}')
    print('-' * 78)

    for fam in sorted(fam_files):
        samples = []
        for f, W, H in fam_files[fam]:
            d = json.load(open(f, encoding='utf-8'))
            samples.append((W, H, d.get('regions', {})))
        keys: set[str] = set()
        for _, _, regs in samples:
            keys.update(regs.keys())

        flat_max = 0.0
        lin_max = 0.0
        mid_dev_max = 0.0
        n = len(samples)

        for k in sorted(keys):
            present = [
                (W, H, regs[k])
                for W, H, regs in samples
                if isinstance(regs.get(k), dict) and not is_banner(regs[k])
            ]
            if len(present) < 1:
                continue
            ws = [p[0] for p in present]
            hs = [p[1] for p in present]
            lefts = [(p[2].get('left_ratio') or 0) for p in present]
            tops = [(p[2].get('top_ratio') or 0) for p in present]

            # 旧模型: 平局平均(比例)
            al = sum(lefts) / len(lefts)
            at = sum(tops) / len(tops)

            # 新模型: 逐轴线性拟合(像素空间)
            (ax, bx) = _fit1d([float(w) for w in ws], [lefts[i] * ws[i] for i in range(len(ws))])
            (ay, by) = _fit1d([float(h) for h in hs], [tops[i] * hs[i] for i in range(len(hs))])

            for i, (W, H, _) in enumerate(present):
                # flat 漂移
                df = math.hypot((al - lefts[i]) * W, (at - tops[i]) * H)
                flat_max = max(flat_max, df)
                # linear@标定 漂移
                ll = (ax + bx * W) / W
                lt = (ay + by * H) / H
                dl = math.hypot((ll - lefts[i]) * W, (lt - tops[i]) * H)
                lin_max = max(lin_max, dl)

            # 中点: flat 相对 linear 的偏差(精度增益)
            if len(present) >= 2:
                mW = sum(ws) / len(ws)
                mH = sum(hs) / len(hs)
                ll_m = (ax + bx * mW) / mW
                lt_m = (ay + by * mH) / mH
                dev = math.hypot((al - ll_m) * mW, (at - lt_m) * mH)
                mid_dev_max = max(mid_dev_max, dev)

        mid_str = f'{mid_dev_max:14.3f}' if n >= 2 else f'{"—":>16s}'
        print(f'{fam:14s} {n:>4d} {flat_max:10.3f} {lin_max:14.3f} {mid_str}')

    print('-' * 78)
    print('结论: 新模型在标定分辨率漂移≈0(精确匹配优先); 对无精确标定的设备,')
    print('      flat-vs-linear 即线性模型相对平局平均省下的位置误差(精度增益)。')
    print('      移动端各 1 样本 → 两模型皆精确(0), 不参与族内拟合。')


if __name__ == '__main__':
    main()
