# -*- coding: utf-8 -*-
"""预处理×字体 矩阵实验（ADR-100 前置）：找能消掉「描边渲染域差异」的归一组合。

背景：真横幅（游戏艺术渲染：描边/渐变）vs 白底黑字模板直接 NCC ≈0.3 无字体区分度；
合成同域 0.65+。本实验对 ROI 与模板同步施加预处理（二值化/梯度），看哪个组合
能把分数拉回 0.5+ 并拉开两字体差。
"""
import glob
import os
import sys
import unicodedata

import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from font_glyph_benchmark import FONTS, tight_crop, segment_chars, ncc, _rs, load_vocab


def binarize(a: np.ndarray) -> np.ndarray:
    """自适应阈值二值化（局部均值-偏差；前景极性统一：字为暗像素）。"""
    from scipy.ndimage import uniform_filter
    m = uniform_filter(a, size=15)
    d = a - m
    fg = np.where(d < -8, 0.0, 255.0)
    if (fg < 128).mean() > 0.5:
        fg = 255.0 - fg
    return fg


def gradient(a: np.ndarray) -> np.ndarray:
    """Sobel 梯度幅值（字形骨架对描边/填充风格鲁棒）。"""
    from scipy.ndimage import sobel
    gx, gy = sobel(a, axis=1), sobel(a, axis=0)
    g = np.hypot(gx, gy)
    if g.max() > 0:
        g = g / g.max() * 255.0
    return g


PRE = {'raw': lambda a: a, 'bin': binarize, 'grad': gradient}


def main() -> None:
    words = load_vocab()
    chars = sorted({ch for w in words for ch in w if not unicodedata.combining(ch)})
    glyphs = {}
    for fname, fpath in FONTS.items():
        font = ImageFont.truetype(fpath, 44)
        g = {}
        for ch in chars:
            img = Image.new('L', (96, 96), 255)
            ImageDraw.Draw(img).text((4, 4), ch, font=font, fill=0)
            a = np.asarray(img, dtype=np.float32)
            mask = a < 250
            if not mask.any():
                continue
            ys, xs = np.where(mask)
            g[ch] = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        glyphs[fname] = g

    roi_dir = os.path.expandvars(r'%TEMP%\loy_banner_rois')
    files = sorted(glob.glob(os.path.join(roi_dir, '*ally_skill_banner.png')), key=os.path.getmtime)[-20:]
    print(f'样本 {len(files)} 张 × 预处理 {list(PRE)} × 字体 {list(FONTS)}')
    agg: dict = {}
    for pre_name, pre in PRE.items():
        tpls = {f: {ch: pre(t) for ch, t in g.items()} for f, g in glyphs.items()}
        for fp in files:
            roi = pre(np.asarray(Image.open(fp).convert('L'), dtype=np.float32))
            blocks = segment_chars(roi)
            if not blocks:
                continue
            for fname in FONTS:
                scores = []
                for x0, x1 in blocks:
                    b = tight_crop(roi[:, x0:x1])
                    if b.shape[0] < 6 or b.shape[1] < 3:
                        continue
                    best = -1.0
                    for ch, t in tpls[fname].items():
                        th, tw = t.shape
                        sc = b.shape[0] / max(th, 1)
                        t2 = _rs(t, (max(4, int(tw * sc)), b.shape[0]))
                        if abs(t2.shape[1] - b.shape[1]) > max(6, b.shape[1]):
                            continue
                        wm = min(t2.shape[1], b.shape[1])
                        s = ncc(b[:, :wm], t2[:, :wm])
                        if s > best:
                            best = s
                    if best > -1:
                        scores.append(best)
                if scores:
                    agg.setdefault(pre_name, {}).setdefault(fname, []).append(float(np.mean(scores)))
    print('\n预处理 × 字体 平均分（区分度=两字体差）：')
    for pre, byf in agg.items():
        line = ' '.join(f'{f}={np.mean(v):.3f}(n={len(v)})' for f, v in byf.items())
        vals = list(byf.values())
        gap = abs(np.mean(vals[0]) - np.mean(vals[1])) if len(vals) == 2 else 0
        print(f'{pre:5s} {line}  gap={gap:.3f}')


if __name__ == '__main__':
    main()
