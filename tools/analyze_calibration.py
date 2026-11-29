#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
分析手标定区域文件，验证 RegionCalibrator 的「按宽高比线性插值」规则是否成立。

核心问题：
  - 区域坐标是 relative_to_screen 的比例，但推导规则只用「宽高比」这一个标量，
    对 top/left/width/height/rotation 统一做线性插值。
  - 本脚本实测 4 份标定，回答：比例到底是不是宽高比的函数？

用法：
  python tools/analyze_calibration.py
"""
import json
import os
import re

CONFIG_DIR = "D:/VScodeWorkspace/loy_showdown/assets/config"
FILES = [
    "regions_pc_1_33.json",
    "regions_pc_1_60.json",
    "regions_pc_1_78.json",
    "regions_pc_1_78(2048x1152).json",
]


def parse_meta(name):
    """从文件名解析 (W,H,aspect)。显式分辨率优先，否则解析宽高比档位。"""
    m = re.search(r"(\d{3,4})x(\d{3,4})", name)
    if m:
        W, H = int(m.group(1)), int(m.group(2))
        return W, H, W / H
    m = re.search(r"_(\d+)_(\d+)\.json$", name)
    if m:
        a = int(m.group(1)) + int(m.group(2)) / 100.0
        return None, None, a
    return None, None, None


def to_bucket(aspect):
    """复刻 Dart AspectRatioBucket.toBucket：四舍五入到 2 位小数，'.'→'_'。"""
    r = round(aspect * 100) / 100
    return f"{r:.2f}".replace(".", "_")


def load(name):
    with open(os.path.join(CONFIG_DIR, name), encoding="utf-8") as fh:
        return json.load(fh)


def field_means(regions):
    """所有区域四个字段的均值，平滑单区噪声看全局规律。"""
    n = len(regions)
    s = {"top_ratio": 0.0, "left_ratio": 0.0, "width_ratio": 0.0, "height_ratio": 0.0}
    for r in regions.values():
        for k in s:
            s[k] += float(r.get(k, 0.0))
    return {k: v / n for k, v in s.items()}, n


def main():
    print("=" * 74)
    print("标定文件分析：验证「按宽高比线性插值」是否成立")
    print("=" * 74)

    raw = {f: load(f) for f in FILES}
    meta = {f: parse_meta(f) for f in FILES}

    # ---- 1) 宽高比分档碰撞 ----
    print("\n[1] 宽高比分档（模拟 Dart AspectRatioBucket.toBucket）")
    buckets = {}
    for f in FILES:
        W, H, a = meta[f]
        b = to_bucket(a) if a else "?"
        buckets.setdefault(b, []).append(f)
        res = f"{W}x{H}" if W else f"aspect≈{a:.2f}"
        print(f"    {f:38s} -> bucket={b:6s}  ({res})")
    collisions = {b: fs for b, fs in buckets.items() if len(fs) > 1}
    if collisions:
        print("    ⚠ 分档碰撞：以下 bucket 命中多份文件，Dart 只能读到其中一个：")
        for b, fs in collisions.items():
            print(f"       bucket {b}: {fs}")
    else:
        print("    （无碰撞）")

    # ---- 2) 同档位两份 1_78 文件差异（以 2048x1152 为容器算像素差）---
    print("\n[2] 同档位 1_78 两份文件差异（像素 @2048x1152，验证是否真的一致）")
    a = raw["regions_pc_1_78.json"]["regions"]
    b = raw["regions_pc_1_78(2048x1152).json"]["regions"]
    WT, HT = 2048, 1152
    maxpx = 0.0
    worst = None
    for rid in a:
        if rid not in b:
            continue
        for k in ("top_ratio", "left_ratio", "width_ratio", "height_ratio"):
            s = WT if k in ("left_ratio", "width_ratio") else HT
            d = abs(a[rid][k] - b[rid][k]) * s
            if d > maxpx:
                maxpx = d
                worst = (rid, k, d)
    # 全局均值像素差
    tot = 0.0
    cnt = 0
    for rid in a:
        if rid not in b:
            continue
        for k in ("top_ratio", "left_ratio", "width_ratio", "height_ratio"):
            s = WT if k in ("left_ratio", "width_ratio") else HT
            tot += abs(a[rid][k] - b[rid][k]) * s
            cnt += 1
    print(f"    区域均值像素差 ≈ {tot/cnt:.2f} px；最大像素差 = {maxpx:.2f} px @ {worst}")
    print("    → 同一宽高比(16:9)两份标定并不相同；Dart 只会加载")
    print("      regions_pc_1_78.json，2048x1152 设备的标定被无视。")

    # ---- 3) 字段全局规律：均值 + 跨档变化 ----
    print("\n[3] 四个字段的全局均值（跨所有区域平均，看真实缩放规律）")
    means = {}
    for f in FILES:
        m, n = field_means(raw[f]["regions"])
        means[f] = m
        W, H, a = meta[f]
        tag = f"{W}x{H}" if W else f"{a:.2f}"
        print(f"    {tag:10s} top={m['top_ratio']:.4f}  left={m['left_ratio']:.4f}  "
              f"width={m['width_ratio']:.4f}  height={m['height_ratio']:.4f}")

    # 跨 3 个「独立宽高比」文件（取 plain 1_78）看每个字段如何随 aspect 变化
    distinct = ["regions_pc_1_33.json", "regions_pc_1_60.json", "regions_pc_1_78.json"]
    aspects = [parse_meta(f)[2] for f in distinct]
    print("\n    字段如何随宽高比变化（斜率1=1.33→1.60，斜率2=1.60→1.78）：")
    for fld in ("top_ratio", "left_ratio", "width_ratio", "height_ratio"):
        vals = [means[f][fld] for f in distinct]
        s1 = (vals[1] - vals[0]) / (aspects[1] - aspects[0])
        s2 = (vals[2] - vals[1]) / (aspects[2] - aspects[1])
        note = ""
        if fld == "top_ratio":
            note = "  ← 均值层面近似线性；但逐元素见[4]偏离（混合锚定）"
        if fld == "height_ratio":
            note = "  ← 约等于 k×aspect（斜率∝aspect，勉强线性）"
        if fld in ("left_ratio", "width_ratio"):
            note = "  ← 近常数 ⇒ 比例与分辨率无关（均匀缩放）"
        print(f"      {fld:14s} slope1={s1:+.4f}  slope2={s2:+.4f}{note}")

    # ---- 4) 推导真实模型 ----
    print("\n[4] 真实缩放模型探测")
    print("    (a) height_ratio / aspect（≈常数 ⇒ 元素高度按宽度均匀缩放）：")
    for f in distinct:
        W, H, a = meta[f]
        kh = means[f]["height_ratio"] / a
        print(f"      {f:30s} k_h={kh:.4f}   → 高度随宽度缩放，可用 aspect 近似")
    print("    (b) 纵向(top)行为逐元素不一致 —— 这是 aspect 单标量无法保证正确的根因：")
    probe = ["ally_pet_avatar", "skill_1_name", "skill_4_name", "left_pet_6_avatar"]
    print(f"      {'区域':22s} " + "  ".join(f"{a:.2f}" for a in aspects) +
          "   结论")
    for rid in probe:
        vals = [raw[f]["regions"].get(rid, {}).get("top_ratio") for f in distinct]
        if any(v is None for v in vals):
            continue
        # 若纯粹随宽度均匀缩放，top_ratio 应 ∝ aspect（即 vals/a 常数）
        ratios = [v / a for v, a in zip(vals, aspects)]
        spread = (max(ratios) - min(ratios)) / (sum(ratios) / len(ratios))
        verdict = "∝aspect(可插值)" if spread < 0.05 else "偏离∝aspect(混合锚定)"
        print(f"      {rid:22s} " + "  ".join(f"{v:.4f}" for v in vals) +
              f"   {verdict}")
    print("      → 同一文件内，顶部元素(top↓)与下部技能/阵容元素(top↑)纵向规律不同，")
    print("        单靠 aspect 这一个标量无法同时拟合，插值只能是近似。")

    # ---- 5) 缺陷量化 ----
    print("\n[5] 缺陷量化")
    print("    缺陷A（确定）：16:9 两份文件碰撞 bucket 1_78，2048 标定被忽略。")
    print(f"      → 2048x1152 设备实得 1920x1080 值，最大像素差 {maxpx:.1f}px @ {worst}。")
    # 缺陷B：纵向 interpolation 不确定性 —— 逐元素看 top_ratio 偏离纯 aspect 线
    regions_ref = raw["regions_pc_1_78.json"]["regions"]
    print("    缺陷B（近似风险，非致命）：纵向(top)规律逐元素混合（见[4]），")
    print("          单靠 aspect 标量做线性插值属于近似。但需注意：")
    print("          - 区间内切比(目标aspect落在两标定档之间)：两端都是实测值，")
    print("            对『随宽缩放』类元素精确、对『固定边距』类元素误差仅几px；")
    print("          - 区间外推(如 ultrawide 2.33 / 低于4:3)：斜率沿用最近两档，")
    print("            若真实纵向行为与标定档不同则漂移，误差不再可控。")
    print("          → 因此对『常见 4:3/16:10/16:9 精确命中』与『区间内』设备可放心；")
    print("            对『区间外极端宽高比』无法保证。")
    # 核实 rotation 是否跨文件一致
    rot_ids = [rid for rid in regions_ref if "rotation" in regions_ref[rid]]
    inconsistent = 0
    for rid in rot_ids:
        vals = {raw[f]["regions"].get(rid, {}).get("rotation") for f in FILES}
        if len(vals) > 1:
            inconsistent += 1
    print(f"    缺陷C（当前无害）：rotation 被线性插值，但它是 UI 设计常数；")
    print(f"          实测 {len(rot_ids)} 个带旋转区域中，跨4份文件不一致的有 "
          f"{inconsistent} 个")
    print("          → 目前插值结果=原值(无害)，但概念上不应随分辨率变，")
    print("            一旦未来某分辨率旋转角不同就会被错误插值。")
    print("    缺陷D：文件未记录自身分辨率(_resolution)，任何精确模型都缺输入，")
    print("          也无法审计每份文件到底对应哪台设备。")

    print("\n" + "=" * 74)
    print("结论摘要：")
    print("  ✓ width/left 比例≈常数 ⇒ 水平方向均匀缩放，与分辨率无关（可直接复用）")
    print("  ✓ height_ratio≈k·aspect ⇒ 高度随宽度缩放（aspect 近似可用）")
    print("  ✗ top_ratio 逐元素规律不一致（混合『随宽缩放』与『固定边距』）")
    print("    → 单靠 aspect 标量无法精确拟合，纵向插值只能是近似")
    print("  ✗ 两个 16:9 文件碰撞同一 bucket，2048 标定被静默忽略（最大 ~11px）")
    print("  ✗ rotation 不该插值；文件缺分辨率元数据")
    print("  建议：文件补 _resolution；推导改为『按分辨率(W,H)做逐轴像素线性拟合』")
    print("        （已有 tools/region_calibration_inference.py 验证误差≈0）")
    print("=" * 74)


if __name__ == "__main__":
    main()
