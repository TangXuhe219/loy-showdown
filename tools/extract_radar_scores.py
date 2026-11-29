#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
extract_radar_scores.py — 从 UP 主视频截图里的六维雷达图提取 6 个分值。

v2 重写：单一来源（蓝色数据多边形凸包顶点），不再依赖网格六边形定标。
原因：UP 真实图中网格线条被刻度数字/数据多边形切割，Canny+闭运算无法可靠
连成单一大闭合轮廓。但数据多边形本身是6 边形，凸包近似必得6 顶点。

核心：
  1. ROI 自动裁剪（避开左侧精灵/编号/水印）。
  2. 饱和度分割蓝色数据多边形 → 凸包 → approxPolyDP 得 6 顶点。
  3. 6 顶点质心 = 雷达中心；6 顶点极角排序与 6 轴（顺时针 输出/耐久/速度/特性/属性/技能）逐位对应。
  4. r100 = 6 顶点到中心距离的均值（用均值避免单个顶点偏差）。
  5. 各轴分值 = 该轴顶点距 / r100 * scale_max。

用法：
  python extract_radar_scores.py <image> [--labels 输出,耐久,速度,特性,属性,技能]
                                    [--scale_max 100] [--start_deg -90] [--clockwise]
                                    [--center X,Y] [--r100 N]   # 手动覆盖
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np


def _find_radar_roi(img, sat=40, val=40):
    """找雷达数据多边形 ROI（矩形）。UP 真实图左精灵+右雷达，仅取右侧彩色饱和区。"""
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    s = hsv[:, :, 1].astype(np.int16)
    v = hsv[:, :, 2].astype(np.int16)
    smin = max(sat, 100)
    mask = ((s > smin) & (v > val)).astype(np.uint8) * 255
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    H, W = img.shape[:2]
    img_area = H * W
    cands = [c for c in contours if 0.005 * img_area < cv2.contourArea(c) < 0.30 * img_area]
    if not cands:
        return None
    c = max(cands, key=cv2.contourArea)
    x, y, bw, bh = cv2.boundingRect(c)
    return (x, y, x + bw, y + bh)


def axis_angles(n, start_deg=-90.0, clockwise=True):
    sign = 1.0 if clockwise else -1.0
    return [start_deg + sign * 360.0 / n * k for k in range(n)]


def extract(image_path, labels=None, start_deg=-90.0, clockwise=True,
            center=None, r100=None, sat=40, val=40, scale_max=100.0):
    img = cv2.imread(image_path)
    if img is None:
        raise FileNotFoundError(image_path)
    h_full, w_full = img.shape[:2]

    # 0) 自动 ROI 裁剪
    roi_box = _find_radar_roi(img, sat, val)
    if roi_box is not None:
        x0, y0, x1, y1 = roi_box
        cx0 = (x0 + x1) // 2
        cy0 = (y0 + y1) // 2
        half = max(x1 - x0, y1 - y0) // 2
        side = int(half * 1.30)
        lx = max(0, cx0 - side)
        ly = max(0, cy0 - side)
        rx = min(w_full, cx0 + side)
        ry = min(h_full, cy0 + side)
        img = img[ly:ry, lx:rx].copy()
        print(f"[debug] ROI裁剪: ({lx},{ly})-({rx},{ry})", file=sys.stderr)

    # 1) 蓝色数据多边形 → 凸包 → 6 顶点
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    sm = hsv[:, :, 1].astype(np.int16)
    vm = hsv[:, :, 2].astype(np.int16)
    smin = max(60, sat // 2 + 40)
    mask = ((sm > smin) & (vm > 40)).astype(np.uint8) * 255
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        raise RuntimeError("未检测到数据多边形，请调整 --sat/--val 或手动定标。")
    big = max(contours, key=cv2.contourArea)
    if cv2.contourArea(big) < 500:
        raise RuntimeError("数据多边形太小，疑似噪声。")

    hull = cv2.convexHull(big)
    peri = cv2.arcLength(hull, True)
    # 先对凸包做简化——凸包外缘就是数据多边形外缘，approxPolyDP 能干净得到 6 顶点
    approx = cv2.approxPolyDP(hull, 0.025 * peri, True)
    if len(approx) < 6:
        approx = cv2.approxPolyDP(hull, 0.05 * peri, True)
    if len(approx) > 6:
        approx = cv2.approxPolyDP(hull, 0.012 * peri, True)
    if len(approx) != 6:
        # 兜底：用最远 6 个点
        pts_init = hull.reshape(-1, 2).astype(np.float64)
        centroid = pts_init.mean(axis=0)
        d = np.linalg.norm(pts_init - centroid, axis=1)
        idx = np.argsort(d)[-6:]
        approx = pts_init[idx].reshape(-1, 1, 2).astype(np.int32)
    verts = approx.reshape(-1, 2).astype(np.float64)

    if center is None:
        # 雷达中心 = 6 顶点质心
        center = verts.mean(axis=0)
    center = np.array(center, dtype=np.float64)

    # 2) 6 顶点按极角升序排，与 axis_angles（升序）逐位对应
    n = 6
    angs = axis_angles(n, start_deg, clockwise)
    vec = verts - center
    dists = np.linalg.norm(vec, axis=1)
    vertex_angles = (np.arctan2(vec[:, 1], vec[:, 0]) * 180.0 / np.pi) % 360.0
    order = np.argsort(vertex_angles)

    if r100 is None:
        # r100 = 最远顶点距（对应满分维度；其它维度按距离比例换算）
        # UP 雷达的"外环=100 分"是固定的，最远顶点即该宠物的最高分维度。
        # 均值会被低分维度拉低，导致高分维度被低估；max 才符合"100 分=最远顶点"。
        r100 = float(dists.max())

    print(f"[debug] center=({center[0]:.1f},{center[1]:.1f}) r100={r100:.1f}",
          file=sys.stderr)
    print(f"[debug] 顶点距={dists.round(1).tolist()}", file=sys.stderr)

    scores = []
    # 对每个轴，从排序后的顶点中找角度最近的
    angs_mod = [a % 360.0 for a in angs]
    for i, aa in enumerate(angs_mod):
        diff = np.abs(((vertex_angles - aa + 180.0) % 360.0) - 180.0)
        k = int(np.argmin(diff))
        r = dists[k]
        score = float(np.clip(scale_max * r / r100, 0.0, float(scale_max)))
        scores.append(round(score, 1))

    # 输出
    if labels and len(labels) == n:
        result = {labels[i]: scores[i] for i in range(n)}
    else:
        result = {f"axis_{i}": scores[i] for i in range(n)}

    # 调试图
    dbg = img.copy()
    cv2.drawMarker(dbg, tuple(center.astype(int)), (0, 0, 255), cv2.MARKER_CROSS, 20, 2)
    for i, a in enumerate(angs):
        ar = np.deg2rad(a)
        ex = int(center[0] + np.cos(ar) * r100)
        ey = int(center[1] + np.sin(ar) * r100)
        cv2.line(dbg, tuple(center.astype(int)), (ex, ey), (255, 0, 0), 1)
        vx = int(center[0] + np.cos(ar) * (scores[i] / scale_max) * r100)
        vy = int(center[1] + np.sin(ar) * (scores[i] / scale_max) * r100)
        cv2.circle(dbg, (vx, vy), 4, (0, 255, 0), -1)
        cv2.putText(dbg, f"{scores[i]:.0f}", (vx + 6, vy - 6),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 0), 2)

    return result, dbg, (center, r100)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--labels", default=None,
                    help="逗号分隔的 6 轴名，按轴序(顺时针: 输出→耐久→速度→特性→属性→技能)")
    ap.add_argument("--start_deg", type=float, default=-90.0)
    ap.add_argument("--counter", action="store_true", help="逆时针")
    ap.add_argument("--center", default=None, help="X,Y 手动中心")
    ap.add_argument("--r100", type=float, default=None, help="手动 100 分半径")
    ap.add_argument("--sat", type=int, default=40)
    ap.add_argument("--val", type=int, default=40)
    ap.add_argument("--scale_max", type=float, default=100.0,
                    help="外环对应的分值(默认100；UP主实图外环=100)")
    args = ap.parse_args()

    clockwise = not args.counter
    labels = [x.strip() for x in args.labels.split(",")] if args.labels else None
    center = tuple(float(x) for x in args.center.split(",")) if args.center else None

    result, dbg, (center, r100) = extract(
        args.image, labels=labels, start_deg=args.start_deg, clockwise=clockwise,
        center=center, r100=args.r100, sat=args.sat, val=args.val,
        scale_max=args.scale_max)

    print(json.dumps(result, ensure_ascii=False, indent=2))

    stem = os.path.splitext(os.path.basename(args.image))[0]
    out_dir = os.path.dirname(os.path.abspath(args.image))
    with open(os.path.join(out_dir, f"{stem}_scores.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    cv2.imwrite(os.path.join(out_dir, f"{stem}_debug.png"), dbg)
    print(f"[debug] center=({center[0]:.1f},{center[1]:.1f}) r100={r100:.1f} -> {stem}_debug.png",
          file=sys.stderr)


if __name__ == "__main__":
    main()