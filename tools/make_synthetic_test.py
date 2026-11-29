#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成一张已知分值的合成六边形雷达图，用于验证 extract_radar_scores.py。

用法:
  python make_synthetic_test.py                 # scale_max=100, 默认分值
  python make_synthetic_test.py 150 120 95 138 110 70 145   # scale_max=150 + 6 个真值

网格用深色(低饱和)绘制，确保 Canny 能稳定检测最外层六边形做定标；
数据多边形用高饱和蓝填充，模拟真实截图。
"""
import sys
import math
import numpy as np
import cv2

W = H = 600
C = (W // 2, H // 2)
R100 = 240  # 外环像素半径（对应 scale_max 分值）

# argv[1] = scale_max, argv[2..7] = 6 个真值
scale_max = float(sys.argv[1]) if len(sys.argv) > 1 else 100.0
if len(sys.argv) >= 8:
    VALUES = [float(x) for x in sys.argv[2:8]]
else:
    VALUES = [82.0, 67.0, 91.0, 73.0, 58.0, 88.0]  # 输出/耐久/速度/技能/属性/特性
LABELS = ["输出", "耐久", "速度", "技能", "属性", "特性"]


def vertex(k, frac):
    theta = math.radians(-90 + 60 * k)
    r = R100 * frac
    return (int(C[0] + math.cos(theta) * r), int(C[1] + math.sin(theta) * r))


img = np.full((H, W, 3), 255, dtype=np.uint8)

# 4 层网格六边形（深色低饱和 + 2px 粗线 -> Canny 稳定闭合检测，饱和度分割忽略）
for layer in (0.25, 0.5, 0.75, 1.0):
    pts = np.array([vertex(k, layer) for k in range(6)], np.int32)
    cv2.polylines(img, [pts], True, (70, 70, 70), 2)

# 6 条轴线（浅灰，非闭合，不参与 6 顶点检测）
for k in range(6):
    cv2.line(img, C, vertex(k, 1.0), (130, 130, 130), 1)

# 数据多边形（高饱和蓝填充 + 描边）
data_pts = np.array([vertex(k, VALUES[k] / scale_max) for k in range(6)], np.int32)
cv2.fillPoly(img, [data_pts], (255, 0, 0))          # BGR 纯蓝，高饱和
cv2.polylines(img, [data_pts], True, (0, 0, 200), 2)

# 轴标签文字
for k, lab in enumerate(LABELS):
    x, y = vertex(k, 1.12)
    cv2.putText(img, lab, (x - 12, y + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 0), 1)

stem = f"test_radar_{int(scale_max)}"
cv2.imwrite(f"{stem}.png", img)
print(f"scale_max={scale_max} VALUES={VALUES} -> {stem}.png")
