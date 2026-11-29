#!/usr/bin/env python3
"""CV 特征预计算脚本 — 为多阶段头像匹配 Stage 0/2 离线生成模板特征。

背景（2026-08-10，多阶段头像匹配实施规范 §4）：
- Stage 0（CV 粗筛）和 Stage 2（CV 局部精排）需要模板的灰度/边缘/直方图/
  局部区域特征。这些特征在运行时计算成本高，改为离线预计算。
- 模板源：avatar_template_library 的 PNG（同源截图裁剪，按 aspectBucket 分组）。
- 输出：每个 aspectBucket 一个 .cvf 二进制特征文件，Dart 端直接 mmap/读取。

用法：
    python precompute_cv_features.py \\
        --templates-dir <文档目录>/floating_battle/avatar_templates \\
        --bucket 2_23 \\
        --output-dir assets/config/cv_features

输出：assets/config/cv_features/cv_<bucket>.cvf

二进制格式（.cvf）：
    [4B] magic: "CVF\\x01"
    [4B] num_templates (int32 LE)
    [4B] gray_size (4096 = 64*64)
    [4B] edge_size (4096)
    [4B] rgb_size (12288 = 64*64*3)
    [4B] hist_size (48 = 3ch×16bin)
    [4B] mask_size (4096, 存为 bytes)
    重复 num_templates 次：
      [2B] name_len (int16 LE)
      [name_len B] pet_name (UTF-8)
      [2B] form_len (int16 LE)
      [form_len B] form (UTF-8)
      [4096 B] gray (uint8)
      [4096 B] edge (uint8)
      [12288 B] rgb (uint8)
      [192 B] hist (float32 LE, 48 floats)
"""
import argparse
import json
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

# ── 常量（与 avatar_cv_matcher.dart 一致）───────────────────────

CIRCLE_MASK_RADIUS_RATIO = 0.48
SIZE = 64
BINS = 16


def build_circle_mask() -> np.ndarray:
    """构建 64×64 圆形 mask（True = mask 内）。"""
    cx = cy = (SIZE - 1) / 2.0
    radius = SIZE * CIRCLE_MASK_RADIUS_RATIO
    yy, xx = np.ogrid[:SIZE, :SIZE]
    mask = (xx - cx) ** 2 + (yy - cy) ** 2 <= radius ** 2
    return mask


def normalize_grayscale(image: Image.Image) -> np.ndarray:
    """归一化到 64×64 灰度（双线性插值）。"""
    rs = image.resize((SIZE, SIZE), Image.Resampling.BILINEAR).convert("L")
    return np.asarray(rs, dtype=np.uint8)


def normalize_rgb(image: Image.Image) -> np.ndarray:
    """归一化到 64×64 RGB 交错字节。"""
    rs = image.resize((SIZE, SIZE), Image.Resampling.BILINEAR).convert("RGB")
    arr = np.asarray(rs, dtype=np.uint8)  # (64, 64, 3)
    return arr  # 保持 (H, W, C) 顺序，Dart 端按 row-major 读取


def compute_edge_map(gray: np.ndarray) -> np.ndarray:
    """Sobel-like 边缘图：|dx| + |dy|。"""
    gx = np.abs(np.diff(gray, axis=1, append=gray[:, -1:]))
    gy = np.abs(np.diff(gray, axis=0, append=gray[-1:, :]))
    return np.clip(gx + gy, 0, 255).astype(np.uint8)


def compute_rgb_histogram(rgb: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """RGB 直方图（3ch × 16bin，仅 mask 内像素）。返回 48 维 float32。"""
    hist = np.zeros(BINS * 3, dtype=np.float32)
    pixels = rgb[mask]  # (N, 3)
    if len(pixels) == 0:
        return hist
    for c in range(3):
        channel = pixels[:, c]
        bin_indices = (channel * BINS // 256).clip(0, BINS - 1)
        for b in range(BINS):
            hist[c * BINS + b] = float((bin_indices == b).sum())
    hist /= len(pixels)
    return hist


def load_index(bucket: str, templates_dir: Path) -> list[dict]:
    """加载指定档位的模板索引。"""
    index_path = templates_dir / "index.json"
    if not index_path.exists():
        print(f"[错误] 索引文件不存在: {index_path}")
        sys.exit(1)
    with open(index_path, encoding="utf-8") as f:
        entries = json.load(f)
    filtered = [e for e in entries if e.get("aspectBucket") == bucket]
    if not filtered:
        print(f"[警告] 档位 {bucket} 无模板条目")
    return filtered


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--templates-dir", required=True,
                    help="avatar_template_library 目录（含 index.json 和 PNG）")
    ap.add_argument("--bucket", required=True,
                    help="宽高比档位（如 2_23）")
    ap.add_argument("--output-dir", default="assets/config/cv_features",
                    help="输出目录（默认 assets/config/cv_features）")
    args = ap.parse_args()

    templates_dir = Path(args.templates_dir).expanduser().resolve()
    output_dir = Path(args.output_dir).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    entries = load_index(args.bucket, templates_dir)
    if not entries:
        print(f"档位 {args.bucket} 无模板，跳过")
        return

    mask = build_circle_mask()
    mask_bytes = mask.astype(np.uint8).tobytes()  # 4096 bytes

    # 收集所有模板特征
    templates_data: list[bytes] = []
    for entry in entries:
        pet_name = entry.get("petName", "")
        form = entry.get("form", "")
        file_name = entry.get("file", "")
        if not file_name:
            continue

        image_path = templates_dir / file_name
        if not image_path.exists():
            print(f"[警告] 模板文件缺失: {image_path}")
            continue

        try:
            with Image.open(image_path) as img:
                gray = normalize_grayscale(img)
                rgb = normalize_rgb(img)
        except Exception as e:
            print(f"[警告] 图片解码失败 {image_path}: {e}")
            continue

        edge = compute_edge_map(gray)
        hist = compute_rgb_histogram(rgb, mask)

        # 编码条目
        name_bytes = pet_name.encode("utf-8")
        form_bytes = form.encode("utf-8")
        entry_data = (
            struct.pack("<h", len(name_bytes)) + name_bytes +
            struct.pack("<h", len(form_bytes)) + form_bytes +
            gray.tobytes() +
            edge.tobytes() +
            rgb.tobytes() +
            hist.tobytes()
        )
        templates_data.append(entry_data)

    if not templates_data:
        print(f"[错误] 档位 {args.bucket} 无有效模板")
        return

    # 写入 .cvf 文件
    out_path = output_dir / f"cv_{args.bucket}.cvf"
    with open(out_path, "wb") as f:
        # Header
        f.write(b"CVF\x01")
        f.write(struct.pack("<i", len(templates_data)))
        f.write(struct.pack("<i", SIZE * SIZE))  # gray_size
        f.write(struct.pack("<i", SIZE * SIZE))  # edge_size
        f.write(struct.pack("<i", SIZE * SIZE * 3))  # rgb_size
        f.write(struct.pack("<i", BINS * 3))  # hist_size
        f.write(struct.pack("<i", SIZE * SIZE))  # mask_size
        f.write(mask_bytes)
        # Templates
        for data in templates_data:
            f.write(data)

    print(f"已生成 {out_path}: {len(templates_data)} 模板")


if __name__ == "__main__":
    main()