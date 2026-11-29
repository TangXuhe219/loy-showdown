#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
crop_radar.py — UP 主雷达图一键裁剪工具。
功能：自动定位雷达区并裁出右侧只含雷达+综合分的方形区域，便于提取器稳定处理。

用法：
  python crop_radar.py <input_image> [output_image]
  # 默认输出 <input_stem>_radar.png，与输入同目录。
"""
import sys
import cv2
import numpy as np


def crop_radar(image_path, out_path=None):
    img = cv2.imread(image_path)
    if img is None:
        raise FileNotFoundError(image_path)
    h, w = img.shape[:2]

    # 找最大蓝色饱和块（雷达数据多边形）
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    s = hsv[:, :, 1].astype(np.int16)
    v = hsv[:, :, 2].astype(np.int16)
    mask = ((s > 100) & (v > 40)).astype(np.uint8) * 255
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        raise RuntimeError("未识别到雷达数据区")
    cands = [c for c in contours if 0.005 * h * w < cv2.contourArea(c) < 0.30 * h * w]
    if not cands:
        raise RuntimeError("数据区候选为空")
    big = max(cands, key=cv2.contourArea)
    x, y, bw, bh = cv2.boundingRect(big)

    # 取以雷达中心为中心的方形区域（含完整雷达+综合分大字）
    cx = x + bw // 2
    cy = y + bh // 2
    side = int(max(bw, bh) * 1.5)  # 综合分"83"在水印区域，比雷达半径更大
    # 但综合分位置在雷达右上方 — 水平方向要更多 padding
    side_x = int(bw * 1.8)
    side_y = int(bh * 1.3)
    side = max(side_x, side_y)

    lx = max(0, cx - side // 2)
    ly = max(0, cy - side // 2)
    rx = min(w, cx + side // 2)
    ry = min(h, cy + side // 2)

    cropped = img[ly:ry, lx:rx].copy()

    if out_path is None:
        stem = image_path.rsplit(".", 1)[0]
        out_path = f"{stem}_radar.png"
    cv2.imwrite(out_path, cropped)
    print(f"裁剪: ({lx},{ly})-({rx},{ry}) -> {out_path}")
    print(f"输出尺寸: {cropped.shape[1]}x{cropped.shape[0]}")
    return out_path


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    inp = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) >= 3 else None
    crop_radar(inp, out)