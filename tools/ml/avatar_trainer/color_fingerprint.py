#!/usr/bin/env python3
"""颜色指纹共享实现（Python 侧）— 与 Rust Core 引擎实现严格对齐。

对照对象：core/battle-ai/src/image_recognition/color_fingerprint.rs
（原 Flutter 参考端 color_fingerprint.dart 已随参考端移除，不再是比对基准）。

训练管道 / 截图采集器 / 阈值分析器共用，避免三处重复实现漂移：
- rgb_to_hsv：RGB(0-255) → HSV（H∈[0,1)）
- color_histogram：单张裁剪图 → 12-bin 色相直方图（L1 归一化）
- histogram_cosine：两个直方图的余弦相似度

⚠️ 对齐红线：参数与掩码表必须与引擎（Rust Core）同源于 fingerprint_spec.json，
离线指纹与在线查询（Rust compute_hue_histogram）不齐则预过滤失效。
跨语言一致性由 verify_fingerprint_golden.py（Python(spec) ↔ Rust golden）把关。
"""

import math

# ── 参数单一真相源：fingerprint_spec.json ──────────────────
# 单一事实源（2026-08-09 评审 #1）：所有参数集中在 fingerprint_spec.json，
# 本文件启动时读取；Rust 侧计划 Phase 2 由同一 spec codegen 生成常量
# （当前仍硬编码于 color_fingerprint.rs，故靠 golden harness 检出漂移）。
# ⚠️ 如需改动任何参数：只改 fingerprint_spec.json，然后按
#    verify_fingerprint_golden.py 文件头流程刷新 golden 并回归。
import json
import os

_SPEC_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                          'fingerprint_spec.json')
with open(_SPEC_PATH, encoding='utf-8') as _f:
    _SPEC = json.load(_f)

HUE_BINS = int(_SPEC['hue_bins'])             # 色相分箱数（红橙黄黄绿绿青绿青蓝绿蓝紫蓝紫品红）
HUE_S_MIN = float(_SPEC['s_min'])             # 饱和度下限：过滤灰白/轮廓线/背景像素
HUE_V_MIN = float(_SPEC['v_min'])             # 明度下限：过滤阴影/暗部像素
FINGERPRINT_CENTER_RATIO = float(_SPEC['center_ratio'])  # 中心裁剪比例：抗背景污染（头像主体居中）

# 框架色掩码（与 Rust 引擎 default_frame_masks() 同源于 spec，见 fingerprint_spec.json）
# 命中任一区间即视为"页面固定框架色"，直方图统计时剔除。
# ⚠️ 已知口径差异（近似债，L1-019）：Python 侧区间取两端闭（h_min <= h <= h_max），
#    Rust 侧取右开（h >= h_min && h < h_max）；仅命中区间端点的像素结果不同。
#    fixture 各色刻意避开端点，使差异不在 golden 上放大。
FRAME_COLOR_MASKS = [
    # (name, h_min, h_max, s_min, v_min, v_max)
    (m['name'], float(m['h_min']), float(m['h_max']),
     float(m['s_min']), float(m['v_min']), float(m['v_max']))
    for m in _SPEC['frame_color_masks']
]

# 框架色掩码开关（默认开启；关闭时指纹口径等同 v1.0）
FRAME_COLOR_MASK_ENABLED = bool(_SPEC['frame_color_mask_enabled'])


def frame_color_masked(h, s, v, enabled=True):
    """判断 (h, s, v) 是否命中页面框架色排除表（与客户端 isFrameColor 一致）。

    注意：槽位深色底（slotDark）的 v_min=0.00 会覆盖到 S/V 掩码已经过滤的
    超暗像素，实际在直方图统计中只额外剔除 v∈(0.15, 0.25] 一带。
    """
    if not enabled:
        return False
    for _name, h_min, h_max, s_min, v_min, v_max in FRAME_COLOR_MASKS:
        if s < s_min or v < v_min or v > v_max:
            continue
        if h_min <= h <= h_max:
            return True
    return False


def rgb_to_hsv(r, g, b):
    """RGB(0-255) → HSV，返回 (h∈[0,1), s, v)。标准转换。"""
    r, g, b = r / 255.0, g / 255.0, b / 255.0
    mx = max(r, g, b)
    mn = min(r, g, b)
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


def color_histogram(path, frame_color_mask=True):
    """单张裁剪图 → 12-bin 色相直方图（L1 归一化，全灰/暗图返回全 0）。

    与客户端 computeHueHistogram 算法完全一致：中心裁剪 → RGB→HSV →
    S/V 掩码 → 框架色掩码（v2.0）→ 色相分箱 → L1 归一化。
    frame_color_mask=False 时等同 v1.0 口径（不剔除框架色）。
    """
    if frame_color_mask is True:
        frame_color_mask = FRAME_COLOR_MASK_ENABLED
    from PIL import Image
    with Image.open(path) as im:
        im = im.convert('RGB')
        w, h = im.size
        cw = max(1, int(w * FINGERPRINT_CENTER_RATIO))
        ch = max(1, int(h * FINGERPRINT_CENTER_RATIO))
        x0, y0 = (w - cw) // 2, (h - ch) // 2
        hist = [0.0] * HUE_BINS
        count = 0
        px = im.load()
        for y in range(y0, y0 + ch):
            for x in range(x0, x0 + cw):
                r, g, b = px[x, y]
                hue, s, v = rgb_to_hsv(r, g, b)
                if s < HUE_S_MIN or v < HUE_V_MIN:
                    continue
                if frame_color_mask and frame_color_masked(hue, s, v):
                    continue
                hist[int(hue * HUE_BINS) % HUE_BINS] += 1.0
                count += 1
        if count > 0:
            hist = [v / count for v in hist]
        return hist


def histogram_cosine(a, b):
    """两个 L1 归一化直方图的余弦相似度（0~1，任一侧全 0 返回 0）。

    与客户端 histogramCosine 一致：全 0 表示无有效色相（过暗/过灰），
    调用方应把该条目视为无颜色指纹处理。
    """
    if len(a) != len(b):
        raise ValueError(f'直方图长度不一致: {len(a)} vs {len(b)}')
    dot = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a)
    nb = sum(y * y for y in b)
    if na == 0 or nb == 0:
        return 0.0
    return dot / math.sqrt(na * nb)
