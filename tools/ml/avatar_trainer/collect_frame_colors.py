#!/usr/bin/env python3
"""框架色采样统计（v2.0，见 精灵头像识别_颜色指纹预过滤与融合检索_方案.md §8）。

原理：框架色（左蓝/右橙/槽位黑/HP绿/高亮黄等）在多张不同首发截图中
**同一像素位置保持不变**；而精灵头像/角色/气泡随阵容变化。对多张截图
同坐标网格采样，保留跨截图"低方差"像素（=框架像素），按 HSV 分组输出
分布区间，用于校准 color_fingerprint 的 FRAME_COLOR_MASKS 排除表。

用法：
    python collect_frame_colors.py <首发截图目录>
    python collect_frame_colors.py <图1> <图2> [图3 ...]   # 直接指定文件（同目录混有
    对战等其他场景截图时用此形式，仅传入首发截图，避免跨场景污染不变性判定）

要求：
- 输入全部为首发选择界面截图（横屏，游戏仅横屏模式）
- 分辨率一致（细微差异脚本会统一 resize）
- 建议 ≥2 张且双方阵容不同（阵容差异越大，框架色分离越干净）

输出：每个框架色分组的像素数/覆盖率 + h/s/v 的 p5~p95 区间与均值，
并给出建议的 FRAME_COLOR_MASKS 排除区间（直接可回填方案 §8.2）。

⚠️ 与 color_fingerprint.py 的 rgb_to_hsv 算法严格一致（对齐红线）。
"""

import math
import os
import sys

from PIL import Image


def rgb_to_hsv(r, g, b):
    """RGB(0-255) → (h∈[0,1), s, v)。与 color_fingerprint.py 完全一致。"""
    r, g, b = r / 255.0, g / 255.0, b / 255.0
    mx, mn = max(r, g, b), min(r, g, b)
    d = mx - mn
    if d == 0:
        h = 0.0
    elif mx == r:
        h = 60.0 * (((g - b) / d) % 6)
    elif mx == g:
        h = 60.0 * ((b - r) / d + 2)
    else:
        h = 60.0 * ((r - g) / d + 4)
    s = 0.0 if mx == 0 else d / mx
    return (h / 360.0) % 1.0, s, mx


# 不变性判定：多张截图同位置每通道最大差 ≤ 该值 → 视为框架像素
INVARIANT_MAX_DIFF = 30

# 框架色分组（顺序 = 判定优先级；暗色优先，避免暗像素被色相组抢走）
GROUPS = [
    # 槽位黑/底部黑：头像槽位深色底、头像下方阴影
    ('slotDark/底部黑', lambda h, s, v: v <= 0.25),
    # 左侧蓝：我方页面蓝绿背景
    ('leftTeal/左侧蓝', lambda h, s, v: 0.45 <= h <= 0.75 and s >= 0.30 and v >= 0.20),
    # 右侧橙：敌方页面橙色背景
    ('rightOrange/右侧橙', lambda h, s, v: (h <= 0.12 or h >= 0.95) and s >= 0.40 and v >= 0.25),
    # HP绿：槽位内固定绿色血条
    ('hpGreen/血条绿', lambda h, s, v: 0.20 <= h <= 0.45 and s >= 0.30 and v >= 0.25),
    # 高亮黄：选中槽位/确认首发按钮/顶部横幅金边
    ('highlightYellow/高亮黄', lambda h, s, v: 0.10 <= h < 0.20 and s >= 0.40 and v >= 0.45),
]


def _open_all(names, resolve):
    imgs = []
    base_size = None
    for n in names:
        im = Image.open(resolve(n)).convert('RGB')
        if base_size is None:
            base_size = im.size
        elif im.size != base_size:
            im = im.resize(base_size, Image.LANCZOS)
        imgs.append((n, im))
    return imgs


def load_images(args):
    """参数为单个目录 → 扫描目录；否则视为显式文件路径列表。"""
    exts = ('.png', '.jpg', '.jpeg', '.webp')
    if len(args) == 1 and os.path.isdir(args[0]):
        names = sorted(p for p in os.listdir(args[0]) if p.lower().endswith(exts))
        if not names:
            sys.exit(f'目录 {args[0]} 下未找到截图文件（png/jpg/jpeg/webp）')
        return _open_all(names, lambda n: os.path.join(args[0], n))
    for p in args:
        if not os.path.isfile(p):
            sys.exit(f'文件不存在: {p}')
    return _open_all(list(args), lambda n: n)


def pct(vals, p):
    if not vals:
        return 0.0
    vals = sorted(vals)
    k = (len(vals) - 1) * p
    f, c = math.floor(k), math.ceil(k)
    return vals[f] if f == c else vals[f] + (vals[c] - vals[f]) * (k - f)


def main():
    if len(sys.argv) < 2:
        sys.exit('用法: python collect_frame_colors.py <首发截图目录 | 图1 图2 ...>')
    imgs = load_images(sys.argv[1:])
    if len(imgs) < 2:
        sys.exit('至少需要 2 张阵容不同的首发截图，才能分离框架色')

    print(f'截图 {len(imgs)} 张: {[n for n, _ in imgs]}')
    w, h = imgs[0][1].size
    print(f'统一分辨率: {w}x{h}')

    step = max(3, w // 240)
    stats = {name: [] for name, _ in GROUPS}
    ungrouped = 0
    total = 0
    invariant = 0

    for y in range(0, h, step):
        for x in range(0, w, step):
            total += 1
            px = [im.getpixel((x, y)) for _, im in imgs]
            # 跨截图每通道最大差 > 阈值 → 非框架像素（头像/角色/气泡等变化内容）
            if max(max(c) - min(c) for c in zip(*px)) > INVARIANT_MAX_DIFF:
                continue
            invariant += 1
            r, g, b = px[0]
            hh, ss, vv = rgb_to_hsv(r, g, b)
            for name, pred in GROUPS:
                if pred(hh, ss, vv):
                    stats[name].append((hh, ss, vv))
                    break
            else:
                ungrouped += 1

    print(f'\n网格点 {total}，框架(不变)像素 {invariant} '
          f'({invariant / total:.1%})，未分组 {ungrouped}')
    print('\n── 各框架色分组分布（p5~p95，用于校准 FRAME_COLOR_MASKS）──')
    for name, _ in GROUPS:
        pts = stats[name]
        if not pts:
            print(f'\n[{name}] 无样本')
            continue
        hs = [p[0] for p in pts]
        ss = [p[1] for p in pts]
        vs = [p[2] for p in pts]
        # 色相跨 0 环绕时（橙/红）p5~p95 可能失真，额外输出均值参考
        h_mean = sum(hs) / len(hs)
        print(f'\n[{name}] 像素 {len(pts)} ({len(pts) / invariant:.1%} of 框架像素)')
        print(f'  h: p5={pct(hs, .05):.3f} p95={pct(hs, .95):.3f} mean={h_mean:.3f}')
        print(f'  s: p5={pct(ss, .05):.3f} p95={pct(ss, .95):.3f} mean={sum(ss) / len(ss):.3f}')
        print(f'  v: p5={pct(vs, .05):.3f} p95={pct(vs, .95):.3f} mean={sum(vs) / len(vs):.3f}')

    print('\n── 建议排除区间（回填方案 §8.2 / 双端 FRAME_COLOR_MASKS）──')
    for name, _ in GROUPS:
        pts = stats[name]
        if not pts:
            continue
        hs = [p[0] for p in pts]
        ss = [p[1] for p in pts]
        vs = [p[2] for p in pts]
        print(f'{name}: h∈[{pct(hs, .05):.2f},{pct(hs, .95):.2f}] '
              f's≥{pct(ss, .05):.2f} v∈[{pct(vs, .05):.2f},{pct(vs, .95):.2f}]')


if __name__ == '__main__':
    main()
