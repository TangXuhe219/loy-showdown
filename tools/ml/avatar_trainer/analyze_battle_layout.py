#!/usr/bin/env python3
"""对战界面布局分析 — 从 4技能/7技能 截图定位 UI 区域矩形。

背景（2026-08-09 用户确认的对战界面文字/底色组合）：
- 技能名称：白底黑字
- 技能显示伤害：黑底绿字
- 精灵名称：透明底白字
- 精灵血量：绿底白字
- 精灵能量：黑灰底白字（能量不足红底红字）
- 技能当前能耗：不纳入识别

方法：对截图按颜色分类（白/黑/绿/红/蓝/橙），对每种目标色做行/列投影，
找出显著聚集的矩形带（连接块），输出像素坐标 + 比例坐标（供标定 JSON 使用）。

用法：
    python analyze_battle_layout.py <截图路径> [--dump]
    --dump 输出每个候选矩形的中心像素（便于肉眼核对）
"""

import sys
from collections import deque

from PIL import Image


def classify(r, g, b):
    """返回颜色类别（用于定位固定 UI 元素）。"""
    mx, mn = max(r, g, b), min(r, g, b)
    d = mx - mn
    # 暗色优先
    if mx < 60:
        return 'black'          # 黑/黑灰（伤害黑底、能量黑灰底、槽位）
    if mx < 110:
        return 'dark'
    # 白：高亮低饱和
    if mx > 200 and d < 40:
        return 'white'
    if d < 30:
        return 'gray'
    # 有色：按色相
    if d == 0:
        return 'gray'
    if mx == r:
        h = 60 * (((g - b) / d) % 6)
    elif mx == g:
        h = 60 * ((b - r) / d + 2)
    else:
        h = 60 * ((r - g) / d + 4)
    if 5 <= h <= 45 and mx > 120:
        return 'orange'
    if 200 <= h <= 270:
        return 'blue'
    if 75 <= h <= 165:
        return 'green'
    if h <= 20 or h >= 340:
        return 'red'
    return 'other'


def project_rects(mask, min_count=200, min_gap=4):
    """对 mask 做行列投影，返回显著聚集矩形列表 [(x0,y0,x1,y1)]。

    先按行找连续段（水平带），再在每个带内按列找连续段（矩形）。
    """
    h, w = mask.shape if hasattr(mask, 'shape') else (len(mask), len(mask[0]))
    # 行投影：行内目标像素数
    row_counts = [sum(1 for c in mask[y] if c) for y in range(h)]
    rows = []
    y = 0
    while y < h:
        if row_counts[y] >= 5:
            y0 = y
            while y < h and row_counts[y] >= 5:
                y += 1
            y1 = y - 1
            if y1 - y0 >= 3:
                rows.append((y0, y1))
        y += 1
    rects = []
    for y0, y1 in rows:
        # 带内列投影
        col_counts = [sum(1 for y in range(y0, y1 + 1) if mask[y][x]) for x in range(w)]
        x = 0
        while x < w:
            if col_counts[x] >= 3:
                x0 = x
                while x < w and col_counts[x] >= 3:
                    x += 1
                x1 = x - 1
                if (x1 - x0 + 1) * (y1 - y0 + 1) >= min_count:
                    rects.append((x0, y0, x1, y1))
            x += 1
    return rects


def analyze(path, annotate=False):
    im = Image.open(path).convert('RGB')
    w, h = im.size
    print(f'尺寸: {w}x{h}  宽高比: {w / h:.3f} bucket={round(w / h, 2)}')
    px = im.load()

    # 降采样步长（2670 宽 → 每 2 像素一采样，性能与精度平衡）
    step = 2
    sw, sh = (w + step - 1) // step, (h + step - 1) // step
    masks = {k: [[False] * sw for _ in range(sh)] for k in
             ['white', 'black', 'green', 'red', 'orange', 'blue']}
    for y in range(0, h, step):
        for x in range(0, w, step):
            r, g, b = px[x, y]
            c = classify(r, g, b)
            if c in masks:
                masks[c][y // step][x // step] = True

    labels = {
        'white': '白（技能名白底/白字区域）',
        'black': '黑/黑灰（伤害黑底/能量黑灰底/槽位）',
        'green': '绿（血量绿底）',
        'red': '红（能量不足红底/其他红元素）',
        'orange': '橙（敌方橙/高亮）',
        'blue': '蓝（我方蓝/能量蓝）',
    }
    # 标注图：各类别候选矩形叠加，颜色与 label 对应
    annotate_colors = {
        'white': (255, 0, 0),      # 红框=白底
        'black': (255, 255, 0),    # 黄框=黑/黑灰
        'green': (0, 255, 0),      # 绿框=绿
        'red': (0, 0, 255),        # 蓝框=红
        'orange': (255, 165, 0),   # 橙框=橙
        'blue': (0, 128, 255),     # 亮蓝框=蓝
    }
    annotated = None
    if annotate:
        annotated = im.copy()
        draw_ctx = annotated.load()

    for k, label in labels.items():
        rects = project_rects(masks[k])
        # 按面积降序，取前 12 个显著矩形
        rects = sorted(rects, key=lambda r: (r[2] - r[0]) * (r[3] - r[1]),
                       reverse=True)[:12]
        if not rects:
            print(f'\n[{label}] 无显著矩形')
            continue
        print(f'\n[{label}] 显著矩形 {len(rects)} 个：')
        for x0, y0, x1, y1 in rects:
            rw, rh = x1 - x0 + 1, y1 - y0 + 1
            area = rw * rh
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            print(f'  像素({x0},{y0})-({x1},{y1}) {rw}x{rh} area={area} '
                  f'中心=({cx:.0f},{cy:.0f}) 比例=left:{x0 / w:.3f} top:{y0 / h:.3f} '
                  f'w:{rw / w:.3f} h:{rh / h:.3f}')
        if annotate:
            color = annotate_colors[k]
            for x0, y0, x1, y1 in rects:
                # 画边框（step 采样坐标系 → 原图坐标）
                sx0, sy0, sx1, sy1 = x0 * step, y0 * step, x1 * step, y1 * step
                for xx in range(sx0, min(sx1 + 1, w)):
                    draw_ctx[xx, sy0] = color
                    draw_ctx[xx, min(sy1, h - 1)] = color
                for yy in range(sy0, min(sy1 + 1, h)):
                    draw_ctx[sx0, yy] = color
                    draw_ctx[min(sx1, w - 1), yy] = color

    if annotate:
        from pathlib import Path
        out = Path(path).with_name(Path(path).stem + '_annotated.png')
        annotated.save(out)
        print(f'\n标注图已保存: {out}')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit('用法: python analyze_battle_layout.py <截图路径> [--annotate]')
    annotate = '--annotate' in sys.argv
    analyze(sys.argv[1], annotate=annotate)
