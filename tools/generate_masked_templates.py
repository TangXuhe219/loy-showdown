#!/usr/bin/env python3
"""生成资源掩码模板数据包 — 供 Rust Core 掩码 NCC 识别管线使用（ADR-033 Phase 1）。

与 generate_head_templates.py 的区别：
  - 输入不变（head_phash_index.json 1053 条 + headicon_256_*.webp RGBA 256x256）
  - 处理链不同：内容包围盒（alpha>0，忽略孤点噪声）→ 等比缩放居中（留边避免贴边）
    → 输出【双通道】：48x48 灰度 + 48x48 掩码（0/255）
  - 逐条校验 contentRatio（B2 <0.10 跳过）与 alpha 全空（B3 跳过），单条异常不阻塞全量

输出契约（对齐 ADR-033 §2.2.1 / §3.1）：
  - assets/data/head-templates_template_index.json
      { "schemaVersion": 1, "templateSize": 48, "count": N,
        "entries": [{ petName, form, phash, offset, length:4608, contentRatio,
                       colorFingerprint:[12 f64] }] }
      colorFingerprint：由源 RGBA webp 计算的 12-bin 色相直方图（L1 归一化），
      移植自 core/battle-ai/src/image_recognition/color_fingerprint.rs 的
      compute_hue_histogram（HSV 阈值过滤 + 中心裁剪 0.7 + 5 个框架色区间排除），
      用于掩码 NCC 的 R9 颜色指纹粗筛（Top-K），保证与 Rust 加载端算法一致。
  - assets/data/head-templates_templates.bin
      每模板 4608 字节 = 2304 字节灰度 + 2304 字节掩码（0/255），连续存储

输入：
  - assets/data/head_phash_index.json（1053 条，含 petName/form/assetPath/phash）
  - assets/images/icons/pets/head_big/*.webp（256x256 头像大图，带 alpha）

依赖：Pillow（pip install Pillow）
"""

import argparse
import json
import sys
from pathlib import Path

from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INDEX = PROJECT_ROOT / "assets" / "data" / "head_phash_index.json"
DEFAULT_OUT_INDEX = PROJECT_ROOT / "assets" / "data" / "head-templates_template_index.json"
DEFAULT_OUT_BIN = PROJECT_ROOT / "assets" / "data" / "head-templates_templates.bin"

TEMPLATE_SIZE = 48
MASK_BYTES = TEMPLATE_SIZE * TEMPLATE_SIZE          # 2304
TEMPLATE_BYTES = MASK_BYTES * 2                      # 4608 = 灰度2304 + 掩码2304

# 默认边界（ADR-033 §2.2.1 / B2），可用 --content-ratio-min 覆盖
DEFAULT_CONTENT_RATIO_MIN = 0.10
# 内容留边（避免贴边），模板边长 48 → 内容区最大 40x40
DEFAULT_MARGIN = 4
# bbox 孤点噪声阈值：某行/列 alpha>0 的像素数 <= 该值视为噪声，从包围盒两侧裁掉
DEFAULT_NOISE_THRESHOLD = 1


def rgb_to_gray(r, g, b):
    return int(0.299 * r + 0.587 * g + 0.114 * b)


# ===== 颜色指纹（移植自 color_fingerprint.rs，字段与 Rust 端严格对齐） =====

# 5 个 HSV 框架色排除区间（来自 fingerprint_spec.json / default_frame_masks()）
# 每项：(name, h_min, h_max, s_min, v_min, v_max)
FRAME_MASKS = [
    ("leftTeal",        0.545, 0.570, 0.55, 0.25, 0.75),
    ("rightOrange",     0.060, 0.085, 0.60, 0.25, 0.80),
    ("slotDark",        0.000, 1.000, 0.00, 0.00, 0.25),
    ("hpGreen",         0.225, 0.255, 0.48, 0.45, 0.85),
    ("highlightYellow", 0.115, 0.155, 0.40, 0.70, 1.00),
]

# 直方图配置（HueHistogramConfig::default()）
CFG_BINS = 12
CFG_S_MIN = 0.2
CFG_V_MIN = 0.15
CFG_CENTER_RATIO = 0.7


def rgb_to_hsv(r, g, b):
    """RGB→HSV。r,g,b:[0,255]；返回 (h:[0,1), s:[0,1], v:[0,1])。

    严格对齐 color_fingerprint.rs::rgb_to_hsv（f64 运算，负 h 由 +360 归一）。
    """
    r, g, b = r / 255.0, g / 255.0, b / 255.0
    mx = max(r, g, b)
    mn = min(r, g, b)
    delta = mx - mn

    v = mx
    s = 0.0 if mx == 0.0 else delta / mx

    if delta == 0.0:
        h = 0.0
    elif mx == r:
        h = 60.0 * ((g - b) / delta % 6.0)
        if h < 0.0:
            h += 360.0
        h /= 360.0
    elif mx == g:
        h = 60.0 * ((b - r) / delta + 2.0)
        if h < 0.0:
            h += 360.0
        h /= 360.0
    else:
        h = 60.0 * ((r - g) / delta + 4.0)
        if h < 0.0:
            h += 360.0
        h /= 360.0
    return h, s, v


def compute_color_fingerprint(img):
    """从 RGBA 图像计算 12-bin 归一化色相直方图（颜色指纹）。

    严格对齐 color_fingerprint.rs::compute_hue_histogram：
      中心裁剪（0.7 比例）→ S/V 阈值过滤 → 框架色区间排除 → 12-bin L1 归一化。
    返回 [float]*12；无有效色相像素时为全 0。
    """
    rgba = img.convert("RGBA")
    w, h = rgba.size
    data = list(rgba.getdata())  # 每像素 (r,g,b,a)

    cw = int(w * CFG_CENTER_RATIO)
    ch = int(h * CFG_CENTER_RATIO)
    x0 = (w - cw) // 2
    y0 = (h - ch) // 2

    hist = [0.0] * CFG_BINS
    total = 0
    for y in range(y0, y0 + ch):
        rowoff = y * w
        for x in range(x0, x0 + cw):
            r, g, b, _a = data[rowoff + x]
            hv, s, v = rgb_to_hsv(r, g, b)

            # S/V 阈值过滤（灰白/阴影）
            if s < CFG_S_MIN or v < CFG_V_MIN:
                continue

            # 框架色区间排除
            hit = False
            for _name, h_min, h_max, s_min, v_min, v_max in FRAME_MASKS:
                if h_min <= hv < h_max and s >= s_min and v_min <= v < v_max:
                    hit = True
                    break
            if hit:
                continue

            # 分箱
            bin_i = int(hv * CFG_BINS)
            if bin_i < CFG_BINS:
                hist[bin_i] += 1.0
                total += 1

    # L1 归一化
    if total > 0:
        inv = 1.0 / total
        for i in range(CFG_BINS):
            hist[i] *= inv
    return hist


def resize_bilinear(src, src_w, src_h, dst_w, dst_h):
    dst = [0] * (dst_w * dst_h)
    x_ratio = src_w / dst_w
    y_ratio = src_h / dst_h
    for dy in range(dst_h):
        for dx in range(dst_w):
            sx = dx * x_ratio
            sy = dy * y_ratio
            x0 = int(sx)
            y0 = int(sy)
            x1 = min(x0 + 1, src_w - 1)
            y1 = min(y0 + 1, src_h - 1)
            x_frac = sx - x0
            y_frac = sy - y0
            v00 = src[y0 * src_w + x0]
            v10 = src[y0 * src_w + x1]
            v01 = src[y1 * src_w + x0]
            v11 = src[y1 * src_w + x1]
            v = (v00 * (1 - x_frac) * (1 - y_frac) +
                 v10 * x_frac * (1 - y_frac) +
                 v01 * (1 - x_frac) * y_frac +
                 v11 * x_frac * y_frac)
            dst[dy * dst_w + dx] = int(round(v))
    return dst


def dct_1d(data):
    import math
    n = len(data)
    result = [0.0] * n
    inv_n = 1.0 / n
    sqrt_inv_n = inv_n ** 0.5
    sqrt_2n = (2.0 / n) ** 0.5
    for k in range(n):
        ck = sqrt_inv_n if k == 0 else sqrt_2n
        s = 0.0
        for i in range(n):
            s += data[i] * math.cos((2 * i + 1) * k * math.pi / (2 * n))
        result[k] = ck * s
    return result


def dct_2d(data, size):
    rows = [0.0] * (size * size)
    for y in range(size):
        row = data[y * size:(y + 1) * size]
        t = dct_1d(row)
        for x in range(size):
            rows[y * size + x] = t[x]
    result = [0.0] * (size * size)
    for x in range(size):
        col = [rows[y * size + x] for y in range(size)]
        t = dct_1d(col)
        for y in range(size):
            result[y * size + x] = t[y]
    return result


def compute_phash(gray_pixels, width, height):
    # 与 generate_head_templates.py / Rust 实现一致的 DCT pHash
    resized = resize_bilinear(gray_pixels, width, height, 32, 32)
    float_data = [float(v) for v in resized]
    dct = dct_2d(float_data, 32)
    top_left = []
    for y in range(8):
        for x in range(8):
            if x == 0 and y == 0:
                continue
            top_left.append(dct[y * 32 + x])
    mean = sum(top_left) / len(top_left)
    hash_val = 0
    for i, val in enumerate(top_left):
        if val > mean:
            hash_val |= 1 << (63 - i)
    return hash_val


def compute_content_bbox(alpha, width, height, noise_threshold):
    """返回内容包围盒 (x0, y0, x1, y1) 与 alpha>0 像素总数；无内容返回 (None, 0)。

    忽略孤点噪声：对某行/列，若 alpha>0 像素数 <= noise_threshold，
    则视为孤点，从包围盒两侧裁剪，避免单像素噪声撑大包围盒。
    """
    cols = [0] * width
    rows = [0] * height
    count = 0
    for y in range(height):
        rowbase = y * width
        for x in range(width):
            if alpha[rowbase + x] > 0:
                cols[x] += 1
                rows[y] += 1
                count += 1
    if count == 0:
        return None, 0

    x0 = 0
    while x0 < width and cols[x0] <= noise_threshold:
        x0 += 1
    x1 = width - 1
    while x1 >= 0 and cols[x1] <= noise_threshold:
        x1 -= 1
    y0 = 0
    while y0 < height and rows[y0] <= noise_threshold:
        y0 += 1
    y1 = height - 1
    while y1 >= 0 and rows[y1] <= noise_threshold:
        y1 -= 1

    if x0 > x1 or y0 > y1:
        return None, count
    return (x0, y0, x1, y1), count


def build_template(img, template_size, margin, content_ratio_min, noise_threshold):
    """从 RGBA 头像图构建掩码模板。

    返回 (gray_48, mask_48, content_ratio, phash) 或 (None, reason)。
    reason 为跳过原因：'alpha_empty'（B3）/ 'content_ratio'（B2）。
    """
    rgba = img.convert("RGBA")
    w, h = rgba.size
    # 提取 alpha 通道：getdata 返回 (r,g,b,a) 元组，取每像素 a
    alpha = [pixel[3] for pixel in rgba.getdata()]

    bbox, count = compute_content_bbox(alpha, w, h, noise_threshold)

    # B3：alpha 全空（资产损坏）
    if bbox is None:
        return None, "alpha_empty"

    # B2：contentRatio < 阈值（有效内容过少，模板无价值）
    content_ratio = count / (w * h)
    if content_ratio < content_ratio_min:
        return None, "content_ratio"

    x0, y0, x1, y1 = bbox
    crop = rgba.crop((x0, y0, x1 + 1, y1 + 1))

    # 等比缩放居中：内容最长边缩到 content_box 内，留边避免贴边
    crop_w = x1 - x0 + 1
    crop_h = y1 - y0 + 1
    inner = template_size - 2 * margin
    if inner <= 0:
        raise ValueError("margin 过大，内边距非正")
    scale = min(inner / crop_w, inner / crop_h)
    sw = max(1, int(round(crop_w * scale)))
    sh = max(1, int(round(crop_h * scale)))
    resized = crop.resize((sw, sh), Image.BILINEAR)

    canvas = Image.new("RGBA", (template_size, template_size), (0, 0, 0, 0))
    ox = (template_size - sw) // 2
    oy = (template_size - sh) // 2
    canvas.paste(resized, (ox, oy), resized)

    gray_48 = [0] * (template_size * template_size)
    mask_48 = [0] * (template_size * template_size)
    for y in range(template_size):
        for x in range(template_size):
            r, g, b, a = canvas.getpixel((x, y))
            idx = y * template_size + x
            gray_48[idx] = rgb_to_gray(r, g, b)
            # alpha>0 → 掩码 255（内容参与计算）；否则 0（背景像素不参与）
            mask_48[idx] = 255 if a > 0 else 0

    phash = compute_phash(gray_48, template_size, template_size)
    return (gray_48, mask_48, content_ratio, phash), None


def main(argv=None):
    parser = argparse.ArgumentParser(description="生成资源掩码模板（ADR-033 Phase 1）")
    parser.add_argument("--index", type=Path, default=DEFAULT_INDEX,
                        help="驱动索引 head_phash_index.json")
    parser.add_argument("--out-index", type=Path, default=DEFAULT_OUT_INDEX,
                        help="输出掩码模板索引 JSON")
    parser.add_argument("--out-bin", type=Path, default=DEFAULT_OUT_BIN,
                        help="输出掩码模板二进制")
    parser.add_argument("--template-size", type=int, default=TEMPLATE_SIZE,
                        help="模板边长（默认 48）")
    parser.add_argument("--margin", type=int, default=DEFAULT_MARGIN,
                        help="内容留边像素（默认 4）")
    parser.add_argument("--content-ratio-min", type=float, default=DEFAULT_CONTENT_RATIO_MIN,
                        help="contentRatio 下限，低于则跳过（B2，默认 0.10）")
    parser.add_argument("--noise-threshold", type=int, default=DEFAULT_NOISE_THRESHOLD,
                        help="bbox 孤点噪声阈值（默认 1）")
    parser.add_argument("--show-skip", action="store_true", default=True,
                        help="打印每条跳过原因（默认开）")
    parser.add_argument("--quiet", action="store_true", help="关闭逐条进度与跳过低噪音")
    args = parser.parse_args(argv)

    size = args.template_size
    mask_bytes = size * size
    template_bytes = mask_bytes * 2
    index_path = args.index
    out_index_path = args.out_index
    out_bin_path = args.out_bin

    print(f"[generate_masked_templates] 读取索引: {index_path}")
    if not index_path.exists():
        print(f"  [ERROR] 索引不存在: {index_path}")
        return 1
    with open(index_path, "r", encoding="utf-8") as f:
        index_data = json.load(f)

    entries = index_data["entries"]
    total = len(entries)
    expected_count = index_data.get("count", total)
    print(f"[generate_masked_templates] 共 {total} 条条目（index count={expected_count}）")

    out_entries = []
    bin_data = bytearray()
    success = 0
    skip_missing = 0
    skip_alpha_empty = 0
    skip_content_ratio = 0
    skip_error = 0
    phash_diff = 0
    fp_empty = 0

    for i, entry in enumerate(entries):
        pet_name = entry["petName"]
        form = entry.get("form", "")
        asset_path = entry["assetPath"]
        img_path = PROJECT_ROOT / asset_path

        if not img_path.exists():
            skip_missing += 1
            if not args.quiet and args.show_skip:
                print(f"  [SKIP-missing] {pet_name}/{form} — {img_path}")
            continue

        try:
            img = Image.open(img_path)
        except Exception as e:
            skip_error += 1
            if not args.quiet and args.show_skip:
                print(f"  [SKIP-error] {pet_name}/{form} — 加载失败: {e}")
            continue

        result, reason = build_template(img, size, args.margin,
                                        args.content_ratio_min, args.noise_threshold)
        if reason == "alpha_empty":
            skip_alpha_empty += 1
            if not args.quiet and args.show_skip:
                print(f"  [SKIP-alpha_empty] {pet_name}/{form} — {asset_path} (B3)")
            continue
        if reason == "content_ratio":
            skip_content_ratio += 1
            if not args.quiet and args.show_skip:
                print(f"  [SKIP-content_ratio] {pet_name}/{form} — {asset_path} (B2)")
            continue

        gray_48, mask_48, content_ratio, phash = result

        # R9 颜色指纹：由源 RGBA webp 计算 12-bin 色相直方图（对齐 Rust compute_hue_histogram）
        color_fp = compute_color_fingerprint(img)
        if all(v == 0.0 for v in color_fp):
            fp_empty += 1

        # phash 一致性（仅统计，不阻塞）——掩码模板经内容裁剪+居中，与源 phash 会系统性不同，
        # 属预期；此处统计仅用于 QA 观测，不做逐条告警刷屏。
        expected_phash = int(entry.get("phash", "0"), 16)
        if expected_phash and bin(phash ^ expected_phash).count("1") > 10:
            phash_diff += 1

        offset = len(bin_data)
        bin_data.extend(bytes(gray_48))
        bin_data.extend(bytes(mask_48))

        out_entries.append({
            "petName": pet_name,
            "form": form,
            "phash": f"{phash:016x}",
            "offset": offset,
            "length": template_bytes,
            "contentRatio": round(content_ratio, 4),
            "colorFingerprint": [round(v, 6) for v in color_fp],
        })
        success += 1

        if not args.quiet and (i + 1) % 200 == 0:
            print(f"  [PROGRESS] {i + 1}/{total} (成功 {success})")

    # 写入索引 JSON（§3.1）
    out_index = {
        "schemaVersion": 1,
        "templateSize": size,
        "count": success,
        "entries": out_entries,
    }
    out_index_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_index_path, "w", encoding="utf-8") as f:
        json.dump(out_index, f, ensure_ascii=False, indent=2)
    print(f"[generate_masked_templates] 索引已写入: {out_index_path} ({success} 条)")

    # 写入 bin（§3.1）
    with open(out_bin_path, "wb") as f:
        f.write(bin_data)
    bin_size = len(bin_data)
    tmpl_count = bin_size // template_bytes
    print(f"[generate_masked_templates] 模板数据已写入: {out_bin_path} "
          f"({bin_size} 字节, {tmpl_count} 个模板 × {template_bytes} 字节)")

    expected_N = expected_count
    diff = expected_N - success
    print(f"\n[generate_masked_templates] 完成！")
    print(f"  成功: {success}")
    print(f"  跳过（图片不存在）: {skip_missing}")
    print(f"  跳过（alpha 全空 B3）: {skip_alpha_empty}")
    print(f"  跳过（contentRatio 过低 B2）: {skip_content_ratio}")
    print(f"  错误（加载失败）: {skip_error}")
    print(f"  phash 与源索引差异 >10（仅 QA 观测）: {phash_diff}")
    print(f"  颜色指纹全 0（无有效色相像素，仅 QA 观测）: {fp_empty}")
    print(f"  总计（索引 count）: {expected_count}，实际条目: {total}")
    print(f"  V1 校验：N({success}) 与 phash_index count({expected_count}) 差值 = "
          f"{diff}（应等于 跳过异常数 {skip_missing + skip_alpha_empty + skip_content_ratio + skip_error}）")

    ok = (diff == skip_missing + skip_alpha_empty + skip_content_ratio + skip_error)
    print(f"  V1 对齐校验: {'✅ 通过' if ok else '❌ 不一致，请核对日志'}")
    return 0 if (ok and success > 0) else 1


if __name__ == "__main__":
    sys.exit(main())
