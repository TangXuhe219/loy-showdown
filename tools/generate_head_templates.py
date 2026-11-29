#!/usr/bin/env python3
"""生成头像模板数据包 — 供 Rust Core 识别管线使用。

输入：
  - assets/data/head_phash_index.json（1053 条，含 petName/form/assetPath/phash）
  - assets/images/icons/pets/head_big/*.webp（256x256 头像大图）

输出：
  - assets/data/head_template_index.json  — 模板索引
  - assets/data/head_templates.bin        — 48x48 灰度像素数据（连续存储）

流程：
  1. 遍历 head_phash_index.json 条目
  2. 加载 .webp → 缩放到 48x48 → 灰度化
  3. 计算 pHash（DCT-based，与 Rust 实现一致）
  4. 写入 .bin（追加）并记录 offset
  5. 输出索引 JSON

依赖：Pillow（pip install Pillow）
"""

import json
import sys
from pathlib import Path
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
INDEX_PATH = PROJECT_ROOT / "assets" / "data" / "head_phash_index.json"
OUT_INDEX_PATH = PROJECT_ROOT / "assets" / "data" / "head_template_index.json"
OUT_BIN_PATH = PROJECT_ROOT / "assets" / "data" / "head_templates.bin"

TEMPLATE_SIZE = 48


def rgb_to_gray(r, g, b):
    return int(0.299 * r + 0.587 * g + 0.114 * b)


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
    # 1. 缩放到 32x32
    resized = resize_bilinear(gray_pixels, width, height, 32, 32)
    # 2. 转为 float
    float_data = [float(v) for v in resized]
    # 3. 2D DCT
    dct = dct_2d(float_data, 32)
    # 4. 取 8x8 左上（排除 DC [0][0]）
    top_left = []
    for y in range(8):
        for x in range(8):
            if x == 0 and y == 0:
                continue
            top_left.append(dct[y * 32 + x])
    # 5. 均值阈值
    mean = sum(top_left) / len(top_left)
    # 6. 二值化 → 64 位哈希
    hash_val = 0
    for i, val in enumerate(top_left):
        if val > mean:
            hash_val |= 1 << (63 - i)
    return hash_val


def main():
    print(f"[generate_head_templates] 读取索引: {INDEX_PATH}")
    with open(INDEX_PATH, "r", encoding="utf-8") as f:
        index_data = json.load(f)

    entries = index_data["entries"]
    total = len(entries)
    print(f"[generate_head_templates] 共 {total} 条条目")

    out_entries = []
    bin_data = bytearray()
    success = 0
    skip = 0
    error = 0

    for i, entry in enumerate(entries):
        pet_name = entry["petName"]
        form = entry.get("form", "")
        asset_path = entry["assetPath"]
        expected_phash_hex = entry["phash"]

        # assetPath 相对于项目根目录
        img_path = PROJECT_ROOT / asset_path
        if not img_path.exists():
            skip += 1
            continue

        try:
            img = Image.open(img_path).convert("RGBA")
        except Exception as e:
            print(f"  [ERROR] 无法加载: {img_path} — {e}")
            error += 1
            continue

        # 缩放到 48x48
        img_48 = img.resize((TEMPLATE_SIZE, TEMPLATE_SIZE), Image.BILINEAR)

        # 灰度化
        gray_48 = [0] * (TEMPLATE_SIZE * TEMPLATE_SIZE)
        for y in range(TEMPLATE_SIZE):
            for x in range(TEMPLATE_SIZE):
                r, g, b, a = img_48.getpixel((x, y))
                gray_48[y * TEMPLATE_SIZE + x] = rgb_to_gray(r, g, b)

        # 计算 pHash 验证
        computed_phash = compute_phash(gray_48, TEMPLATE_SIZE, TEMPLATE_SIZE)
        computed_hex = f"{computed_phash:016x}"
        expected_phash = int(expected_phash_hex, 16)
        hamming = bin(computed_phash ^ expected_phash).count("1")

        if hamming > 10:
            print(f"  [WARN] pHash 偏差较大: {pet_name}/{form} — "
                  f"期望={expected_phash_hex} 计算={computed_hex} 汉明距离={hamming}")

        # 追加到 bin
        offset = len(bin_data)
        bin_data.extend(bytes(gray_48))

        out_entries.append({
            "petName": pet_name,
            "form": form,
            "phash": computed_hex,
            "offset": offset,
            "length": TEMPLATE_SIZE * TEMPLATE_SIZE,
        })
        success += 1

        if (i + 1) % 200 == 0:
            print(f"  [PROGRESS] {i + 1}/{total}")

    # 写入索引 JSON
    out_index = {
        "version": 1,
        "templateSize": TEMPLATE_SIZE,
        "count": success,
        "entries": out_entries,
    }
    with open(OUT_INDEX_PATH, "w", encoding="utf-8") as f:
        json.dump(out_index, f, ensure_ascii=False, indent=2)
    print(f"[generate_head_templates] 索引已写入: {OUT_INDEX_PATH} ({success} 条)")

    # 写入 bin
    with open(OUT_BIN_PATH, "wb") as f:
        f.write(bin_data)
    bin_size = len(bin_data)
    tmpl_count = bin_size // (TEMPLATE_SIZE * TEMPLATE_SIZE)
    print(f"[generate_head_templates] 模板数据已写入: {OUT_BIN_PATH} "
          f"({bin_size} 字节, {tmpl_count} 个模板)")

    print(f"\n[generate_head_templates] 完成！")
    print(f"  成功: {success}")
    print(f"  跳过（图片不存在）: {skip}")
    print(f"  错误: {error}")
    print(f"  总计: {total}")

    return 0 if error == 0 else 1


if __name__ == "__main__":
    sys.exit(main())