#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
根据手标定文件, 推导每个宽高比家族的『动态默认 regions』。
规则(用户声明):
  1. 除左右横幅外, 所有选区的 width/height 比值固定、旋转角固定 -> 取平均值。
     横幅改用尺寸(像素面积)最大的那份标定, 防止小尺寸遗漏信息。
  2. 按我方(左半屏)/敌方(右半屏)分别计算:
       左半: 以左上角为原点, 记录选区中心点 (cx, cy)
       右半: 以右上角为原点, 记录选区中心点 (cx, cy)  (cx 从右边缘量起)
  3. 标定文件只读不写; 本脚本推导出的默认值是『动态』的(由标定派生, 非手工维护)。

用法:
  python tools/derive_region_defaults.py            # 打印推导 + 回放误差
  python tools/derive_region_defaults.py --emit json # 额外导出每个家族的派生默认值(JSON)
"""
import json
import glob
import os
import re
import sys
import math

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_DIR = os.path.join(ROOT, "assets", "config")

# 文件名: regions_pc_<a>_<bb>(<W>x<H>).json  ->  aspect = a + bb/100
NAME_RE = re.compile(r"regions_pc_(\d+)_(\d+)\((\d+)x(\d+)\)\.json$")
# 兼容旧式无分辨率括号: regions_pc_<a>_<bb>.json  (无 WxH, 仅用于回退)
OLD_RE = re.compile(r"regions_pc_(\d+)_(\d+)\.json$")


def parse_filename(fname):
    m = NAME_RE.search(fname)
    if m:
        a, b, W, H = m.groups()
        aspect = int(a) + int(b) / 100.0
        return aspect, int(W), int(H)
    m = OLD_RE.search(fname)
    if m:
        a, b = m.groups()
        aspect = int(a) + int(b) / 100.0
        return aspect, None, None
    return None, None, None


def is_banner(reg):
    return "横幅" in (reg.get("name") or "")


def side_of(reg):
    """按中心在屏幕左/右半划分我方(左)/敌方(右)。"""
    left = reg["left_ratio"]
    w = reg["width_ratio"]
    cx = left + w / 2.0
    return "left" if cx < 0.5 else "right"


def center(reg, side):
    """返回 (cx, cy)。左半原点左上角(0,0); 右半原点右上角(1,0), cx 自右边缘量起。"""
    left, top, w, h = reg["left_ratio"], reg["top_ratio"], reg["width_ratio"], reg["height_ratio"]
    cy = top + h / 2.0
    if side == "left":
        cx = left + w / 2.0
    else:
        cx = 1.0 - (left + w / 2.0)
    return cx, cy


def load_family(files):
    """files: list[(fname, aspect, W, H)] 同族。返回 {fname: (W,H,regions)} 与 largest。"""
    data = {}
    areas = {}
    for fname, aspect, W, H in files:
        with open(os.path.join(CONFIG_DIR, fname), encoding="utf-8") as f:
            d = json.load(f)
        data[fname] = (W, H, d.get("regions", {}))
        areas[fname] = (W or 0) * (H or 0)
    largest = max(areas, key=areas.get)
    return data, largest


def derive_family(files):
    data, largest = load_family(files)
    # 收集所有 region key
    keys = set()
    for _, _, regs in data.values():
        keys.update(regs.keys())

    derived = {}
    for k in sorted(keys):
        # 该 key 在哪些文件出现
        present = [(fn, W, H, regs[k]) for fn, (W, H, regs) in data.items() if k in regs]
        if not present:
            continue
        # 横幅: 用最大尺寸那份
        banners = [p for p in present if is_banner(p[3])]
        use_largest = bool(banners)
        if use_largest:
            # 取 largest 文件中的该区域; 若 largest 无此 key 则退化为全部平均
            src = next((p for p in present if p[0] == largest), None)
            if src is None:
                use_largest = False
        if use_largest:
            _, W, H, reg = src
            side = side_of(reg)
            cx, cy = center(reg, side)
            w = reg["width_ratio"]
            h = reg["height_ratio"]
            rot = reg.get("rotation", 0.0)
            derived[k] = {
                "w": w, "h": h, "rot": rot, "cx": cx, "cy": cy,
                "side": side, "banner": True, "src": os.path.basename(src[0]),
            }
        else:
            # 平均: w/h/rot/center
            ws, hs, rots, cxs, cys, sides = [], [], [], [], [], []
            for _, W, H, reg in present:
                side = side_of(reg)
                cx, cy = center(reg, side)
                ws.append(reg["width_ratio"])
                hs.append(reg["height_ratio"])
                if "rotation" in reg:
                    rots.append(reg["rotation"])
                cxs.append(cx)
                cys.append(cy)
                sides.append(side)
            # 侧边应一致(同一选区不会左右跳变); 取众数
            side = max(set(sides), key=sides.count)
            derived[k] = {
                "w": sum(ws) / len(ws),
                "h": sum(hs) / len(hs),
                "rot": (sum(rots) / len(rots)) if rots else 0.0,
                "cx": sum(cxs) / len(cxs),
                "cy": sum(cys) / len(cys),
                "side": side, "banner": False,
                "n": len(present),
            }
    return derived, largest, data


def reconstruct(derived, W, H):
    """由派生默认值还原某一分辨率下的 regions(比例)。"""
    out = {}
    for k, d in derived.items():
        w, h, cx, cy, side = d["w"], d["h"], d["cx"], d["cy"], d["side"]
        if side == "left":
            left = cx - w / 2.0
            top = cy - h / 2.0
        else:
            left = 1.0 - cx - w / 2.0
            top = cy - h / 2.0
        r = {
            "top_ratio": round(top, 6),
            "left_ratio": round(left, 6),
            "width_ratio": round(w, 6),
            "height_ratio": round(h, 6),
        }
        if abs(d["rot"]) > 1e-6:
            r["rotation"] = round(d["rot"], 4)
        out[k] = r
    return out


def main():
    emit = "--emit" in sys.argv
    paths = sorted(glob.glob(os.path.join(CONFIG_DIR, "regions_pc_*.json")))
    fams = {}
    for p in paths:
        fname = os.path.basename(p)
        aspect, W, H = parse_filename(fname)
        if aspect is None:
            print(f"[跳过] 无法解析文件名: {fname}")
            continue
        fams.setdefault(round(aspect, 2), []).append((fname, aspect, W, H))

    print("=" * 90)
    print("标定文件分组(按宽高比家族):")
    for asp in sorted(fams):
        files = fams[asp]
        print(f"  家族 {asp:.2f}: {len(files)} 份 -> " +
              ", ".join(f"{fn}({W}x{H})" if W else fn for fn, _, W, H in files))

    print("\n" + "=" * 90)
    print("回放验证: 用家族派生默认值重建每份标定, 比较重建误差(比例绝对差)")
    print("  [非横幅]=位置真实漂移(模型精度);  [横幅]=故意取最大尺寸, 与较小分辨率有偏差属预期")
    total_nonbanner = 0.0
    for asp in sorted(fams):
        files = fams[asp]
        derived, largest, data = derive_family(files)
        print(f"\n--- 家族 {asp:.2f} (largest={os.path.basename(largest)}) ---")
        fam_max_nb = 0.0
        worst_nb = None
        fam_max_b = 0.0
        worst_b = None
        for fn, (W, H, regs) in data.items():
            recon = reconstruct(derived, W or 1920, H or 1080)
            for k, reg in regs.items():
                if k not in recon:
                    continue
                err = max(
                    abs(recon[k]["left_ratio"] - reg["left_ratio"]),
                    abs(recon[k]["top_ratio"] - reg["top_ratio"]),
                    abs(recon[k]["width_ratio"] - reg["width_ratio"]),
                    abs(recon[k]["height_ratio"] - reg["height_ratio"]),
                )
                is_b = derived.get(k, {}).get("banner", False)
                if is_b:
                    if err > fam_max_b:
                        fam_max_b = err
                        worst_b = (os.path.basename(fn), k, err)
                else:
                    if err > fam_max_nb:
                        fam_max_nb = err
                        worst_nb = (os.path.basename(fn), k, err)
        pxb = fam_max_nb * (H or 1080)
        pxb2 = fam_max_b * (H or 1080)
        print(f"    非横幅最大误差={fam_max_nb:.5f} (~{pxb:.1f}px @H={H or 1080}) worst={worst_nb}")
        print(f"    横幅最大误差  ={fam_max_b:.5f} (~{pxb2:.1f}px @H={H or 1080}) worst={worst_b}  [预期, 取最大尺寸]")
        total_nonbanner = max(total_nonbanner, fam_max_nb)

        # 展示 size 固定的证据: 取一个非横幅区域, 打印 w/h 在各文件上的极差
        sample = next((k for k in derived if not derived[k]["banner"]
                       and "avatar" in k and "ally" in k), None)
        if sample:
            spread_w, spread_h = [], []
            for fn, (W, H, regs) in data.items():
                if sample in regs:
                    spread_w.append(regs[sample]["width_ratio"])
                    spread_h.append(regs[sample]["height_ratio"])
            if spread_w:
                print(f"    [size固定性] {sample}: w极差={max(spread_w)-min(spread_w):.5f}, "
                      f"h极差={max(spread_h)-min(spread_h):.5f}  (≈0 说明 size 固定)")

    print("\n" + "=" * 90)
    print(f"全部家族非横幅最大重建误差 = {total_nonbanner:.5f}")
    if total_nonbanner < 0.02:
        print("结论: 非横幅位置漂移 ≤ 2%(最差约 20px), 模型可保证动态默认『近似正确』。")
    else:
        print("结论: 非横幅漂移偏大, 需复核标定的位置一致性。")

    if emit:
        out = {}
        for asp in sorted(fams):
            files = fams[asp]
            derived, largest, _ = derive_family(files)
            out[f"{asp:.2f}"] = {
                "largest": os.path.basename(largest),
                "regions": {k: {kk: round(vv, 6) if isinstance(vv, float) else vv
                                for kk, vv in d.items() if kk not in ("src",)}
                            for k, d in derived.items()},
            }
        outpath = os.path.join(ROOT, "tools", "_derived_region_defaults.json")
        with open(outpath, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=2)
        print(f"\n派生默认值已写入: {outpath}  (族数={len(out)})")


if __name__ == "__main__":
    main()
