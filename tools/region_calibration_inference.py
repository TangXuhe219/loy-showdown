#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
region_calibration_inference.py

从多份不同分辨率的战斗区域标定 JSON 推断「分辨率 -> 区域位置」的变化规律，
并据此合成任意目标分辨率的标定配置文件。

与现有 battle_1920x1200_1.6.json 同 schema：
  - 坐标以相对屏幕的比例存储: top_ratio / left_ratio / width_ratio / height_ratio
  - 文件名格式: battle_{W}x{H}_{scale}.json  (scale = UI 缩放系数, 可选)

用法:
  # 1) 推断变化规律 + 输出分类报告 (stable=等比 / responsive=边缘锚定)
  python region_calibration_inference.py infer  <file1.json> [file2.json ...]

  # 2) 合成目标分辨率配置 (需 >=2 份标定)
  python region_calibration_inference.py synth <std.json> <res1.json> [res2.json ...] \
        --target 2560x1600 [--out battle_2560x1600_inferred.json]

  # 3) 自检 demo: 用标准文件合成一份"响应式"第二分辨率并回推, 验证推断正确
  python region_calibration_inference.py demo <std.json>

原理:
  像素空间中对每个区域建模为关于分辨率分量的线性函数 (假设宽/高可分离):
      x(W) = ax + bx*W        y(H) = ay + by*H
      w(W) = aw + bw*W        h(H) = ah + bh*H
  - 等比缩放区域: ax,ay,aw,ah ≈ 0, 比例与分辨率无关 -> 直接复用比例, 无需重标定。
  - 边缘锚定区域: 体现为固定像素偏移 (a≠0) -> 用最小二乘拟合线性模型, 在任意分辨率预测。
  分类: 统计某区域各比例在已标定分辨率上的极差; < 阈值 -> 判定等比稳定。
  合成: 稳定区域套用参考比例; 非稳定区域用拟合模型算像素盒再除 W,H 还原比例。

注: 本工具只处理"分辨率"这一个变量轴。UI 缩放系数(文件名里的 1.6)是独立轴,
    请保持 UI 缩放不变、只换分辨率来标定分辨率规律; 另用一份不同缩放的标定来标定缩放规律。
"""

import json
import re
import sys
import os
import tempfile
from pathlib import Path

STD_TOL = 0.01  # 比例极差阈值: 小于此判定为「等比稳定」
RES_RE = re.compile(r"battle_(\d+)x(\d+)_?([\d.]+)?\.json", re.IGNORECASE)


# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------
def parse_res(name):
    m = RES_RE.search(name)
    if m:
        w = int(m.group(1))
        h = int(m.group(2))
        s = float(m.group(3)) if m.group(3) else None
        return w, h, s
    return None, None, None


def load(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def px_box(region, W, H):
    l = region["left_ratio"] * W
    t = region["top_ratio"] * H
    w = region["width_ratio"] * W
    h = region["height_ratio"] * H
    return l, t, w, h


def fit_linear_1d(xs, ys):
    """拟合 y = a + b*x。2 点精确, 3+ 点最小二乘, 1 点退化为常数。"""
    n = len(xs)
    if n == 1:
        return ys[0], 0.0
    if n == 2:
        x0, x1 = xs
        y0, y1 = ys
        if x1 == x0:
            return y0, 0.0
        b = (y1 - y0) / (x1 - x0)
        a = y0 - b * x0
        return a, b
    Sx = sum(xs)
    Sy = sum(ys)
    Sxx = sum(x * x for x in xs)
    Sxy = sum(x * y for x, y in zip(xs, ys))
    den = n * Sxx - Sx * Sx
    if den == 0:
        return Sy / n, 0.0
    b = (n * Sxy - Sx * Sy) / den
    a = (Sy - b * Sx) / n
    return a, b


# ---------------------------------------------------------------------------
# 区域模型
# ---------------------------------------------------------------------------
class RegionModel:
    def __init__(self, key, name, scene, description, rotation=None):
        self.key = key
        self.name = name
        self.scene = scene
        self.description = description
        self.rotation = rotation
        self.samples = []  # (W, H, l, t, w, h)  像素盒

    def add(self, W, H, box):
        self.samples.append((W, H) + tuple(box))

    @property
    def n(self):
        return len(self.samples)

    def ratios_list(self):
        """返回每个样本的四比例, 用于稳定性判定。"""
        out = []
        for W, H, l, t, w, h in self.samples:
            out.append((l / W, t / H, w / W, h / H))
        return out

    def is_stable(self, tol=STD_TOL):
        rs = self.ratios_list()
        if len(rs) < 2:
            return True  # 单样本无法判定, 视为稳定(直接复用)
        for i in range(4):
            vals = [r[i] for r in rs]
            if max(vals) - min(vals) > tol:
                return False
        return True

    def ref_ratios(self):
        W, H, l, t, w, h = self.samples[0]
        return (l / W, t / H, w / W, h / H)

    def fit(self):
        """拟合 x(W), y(H), w(W), h(H) 四个线性模型。"""
        Ws = [s[0] for s in self.samples]
        Hs = [s[1] for s in self.samples]
        ls = [s[2] for s in self.samples]
        ts = [s[3] for s in self.samples]
        ws = [s[4] for s in self.samples]
        hs = [s[5] for s in self.samples]
        self.coef = {
            "x": fit_linear_1d(Ws, ls),
            "y": fit_linear_1d(Hs, ts),
            "w": fit_linear_1d(Ws, ws),
            "h": fit_linear_1d(Hs, hs),
        }

    def predict(self, Wt, Ht):
        stable = self.is_stable()
        if stable or self.n < 2:
            lr, tr, wr, hr = self.ref_ratios()
            derived = False
        else:
            self.fit()
            ax, bx = self.coef["x"]
            ay, by = self.coef["y"]
            aw, bw = self.coef["w"]
            ah, bh = self.coef["h"]
            l = max(0.0, ax + bx * Wt)
            t = max(0.0, ay + by * Ht)
            w = max(0.0, aw + bw * Wt)
            h = max(0.0, ah + bh * Ht)
            lr = l / Wt
            tr = t / Ht
            wr = w / Wt
            hr = h / Ht
            derived = True
        region = {
            "name": self.name,
            "scene": self.scene,
            "description": self.description + (" [模型推断]" if derived else ""),
            "top_ratio": round(tr, 6),
            "left_ratio": round(lr, 6),
            "width_ratio": round(wr, 6),
            "height_ratio": round(hr, 6),
        }
        if self.rotation is not None:
            region["rotation"] = self.rotation
        return region, derived


# ---------------------------------------------------------------------------
# 构建所有区域的模型
# ---------------------------------------------------------------------------
def build_models(files):
    """files: list of (path, dict_with_resolution_or_None)。返回 (models, meta)。"""
    loaded = []
    for path, data in files:
        if data is None:
            data = load(path)
        W, H, S = parse_res(os.path.basename(path)) if path else (None, None, None)
        # 允许文件内声明分辨率 (优先文件名)
        W = data.get("_resolution_w", W)
        H = data.get("_resolution_h", H)
        if not W or not H:
            raise SystemExit(
                f"[错误] 无法从文件名或字段确定分辨率: {path}\n"
                f"        请使用 battle_{{W}}x{{H}}_{{scale}}.json 命名, "
                f"或在 JSON 顶层加 _resolution_w / _resolution_h。"
            )
        loaded.append((path, W, H, S, data))

    models = {}  # key -> RegionModel
    for path, W, H, S, data in loaded:
        for key, reg in data.get("regions", {}).items():
            if key not in models:
                models[key] = RegionModel(
                    key,
                    reg.get("name", key),
                    reg.get("scene", ""),
                    reg.get("description", ""),
                    reg.get("rotation"),
                )
            models[key].add(W, H, px_box(reg, W, H))

    meta = {
        "resolutions": [(W, H, S) for _, W, H, S, _ in loaded],
        "stable": [k for k, m in models.items() if m.is_stable()],
        "responsive": [k for k, m in models.items() if not m.is_stable()],
    }
    return models, meta


# ---------------------------------------------------------------------------
# 子命令: infer
# ---------------------------------------------------------------------------
def cmd_infer(paths):
    files = [(p, None) for p in paths]
    models, meta = build_models(files)
    print("=" * 70)
    print("分辨率变化规律推断报告")
    print("=" * 70)
    print(f"已标定分辨率: {[(w,h) for w,h,_ in meta['resolutions']]}")
    print(f"区域总数: {len(models)}")
    print(f"等比稳定(直接复用比例): {len(meta['stable'])}")
    print(f"边缘锚定(需线性模型):   {len(meta['responsive'])}")
    print("-" * 70)
    if meta["responsive"]:
        print("锚定区域拟合系数 (x=a+b*W, y=a+b*H, w,w 同理):")
        for k in meta["responsive"]:
            m = models[k]
            m.fit()
            c = m.coef
            print(
                f"  {k:>18} [{m.scene}] x=({c['x'][0]:.1f},{c['x'][1]:.4f}) "
                f"y=({c['y'][0]:.1f},{c['y'][1]:.4f}) "
                f"w=({c['w'][0]:.1f},{c['w'][1]:.4f}) "
                f"h=({c['h'][0]:.1f},{c['h'][1]:.4f})"
            )
    print("=" * 70)
    print("结论:")
    if not meta["responsive"]:
        print("  >> 所有区域比例跨分辨率不变 = 纯等比缩放。现有比例文件可直接")
        print("     套用于任意同宽高比分辨率, 无需逐台标定。")
    else:
        print("  >> 存在锚定区域。请用 `synth` 子命令合成目标分辨率配置:")
        print("     python region_calibration_inference.py synth \\")
        print("         <std.json> <res1.json> ... --target WxH")
    print("=" * 70)


# ---------------------------------------------------------------------------
# 子命令: synth
# ---------------------------------------------------------------------------
def cmd_synth(paths, target, out):
    std_path = paths[0]
    files = [(p, None) for p in paths]
    models, meta = build_models(files)

    Wt, Ht = parse_target(target)
    regions_out = {}
    derived_count = 0
    for k, m in models.items():
        region, derived = m.predict(Wt, Ht)
        if derived:
            derived_count += 1
        regions_out[k] = region

    out_doc = {
        "version": 1,
        "coordinate_mode": "relative_to_screen",
        "screen_orientation": "landscape",
        "_inferred": True,
        "_source_resolutions": [[w, h] for w, h, _ in meta["resolutions"]],
        "_target_resolution": [Wt, Ht],
        "_stable_regions": len(meta["stable"]),
        "_responsive_regions_derived": derived_count,
        "regions": regions_out,
    }
    text = json.dumps(out_doc, ensure_ascii=False, indent=2)
    if out:
        with open(out, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"[OK] 已合成目标分辨率 {Wt}x{Ht} 配置 -> {out}")
        print(f"     复用等比区域 {len(meta['stable'])} 个, 模型推断区域 {derived_count} 个。")
    else:
        print(text)


def parse_target(s):
    m = re.match(r"(\d+)x(\d+)", s, re.IGNORECASE)
    if not m:
        raise SystemExit(f"[错误] --target 格式应为 WxH, 收到: {s}")
    return int(m.group(1)), int(m.group(2))


# ---------------------------------------------------------------------------
# 子命令: demo (自检)
# ---------------------------------------------------------------------------
def make_synthetic_standard():
    """构造一份合成标准文件(覆盖左锚定/右锚定/等比/带旋转), 便于在无真实文件时自检。"""
    W0, H0 = 1920, 1200
    regions = {
        "r_left":  {"name": "左锚定", "scene": "s", "description": "d",
                    "top_ratio": 0.10, "left_ratio": 0.056, "width_ratio": 0.045, "height_ratio": 0.08},
        "r_right": {"name": "右锚定", "scene": "s", "description": "d",
                    "top_ratio": 0.10, "left_ratio": 0.860, "width_ratio": 0.094, "height_ratio": 0.033},
        "r_prop":  {"name": "等比居中", "scene": "s", "description": "d",
                    "top_ratio": 0.45, "left_ratio": 0.45, "width_ratio": 0.10, "height_ratio": 0.10},
        "r_rot":   {"name": "带旋转", "scene": "s", "description": "d",
                    "top_ratio": 0.42, "left_ratio": 0.158, "width_ratio": 0.059, "height_ratio": 0.0226,
                    "rotation": -7.33},
    }
    doc = {"version": 1, "coordinate_mode": "relative_to_screen",
           "screen_orientation": "landscape",
           "_resolution_w": W0, "_resolution_h": H0, "regions": regions}
    return doc, W0, H0


def cmd_demo(std_path):
    """用标准文件(或合成标准)生成一份「响应式」第二分辨率, 再回推第三分辨率, 验证推断误差。"""
    try:
        data = load(std_path)
        W0, H0, _ = parse_res(os.path.basename(std_path))
        if not W0:
            W0, H0 = 1920, 1200
        src_label = std_path
    except (FileNotFoundError, OSError):
        data, W0, H0 = make_synthetic_standard()
        src_label = "(合成标准, 真实文件不可用时回退)"

    W1, H1 = 1280, 800   # 模拟第二分辨率 (不同 UI 缩放场景)
    Wt, Ht = 2560, 1600  # 待预测的目标分辨率

    # 锚定规则(与真值严格一致):
    #   左锚定: 固定左像素边距 + 固定上像素边距; 尺寸等比(width/height 随分辨率)。
    #   右锚定: 固定右像素边距; 尺寸等比。
    def anchor_kind(reg):
        return "left" if reg["left_ratio"] < 0.5 else "right"

    synth = {"version": 1, "coordinate_mode": "relative_to_screen",
             "screen_orientation": "landscape",
             "_resolution_w": W1, "_resolution_h": H1, "regions": {}}
    truth = {}

    for key, reg in data["regions"].items():
        l0, t0, w0, h0 = px_box(reg, W0, H0)
        kind = anchor_kind(reg)
        if kind == "left":
            l1, t1 = l0, t0
            lt, tt = l0, t0
        else:
            right_margin = W0 - (l0 + w0)          # 固定右像素边距
            w_px1 = reg["width_ratio"] * W1         # 等比宽度(像素)
            l1 = (W1 - right_margin) - w_px1
            t1 = t0
            w_pxT = reg["width_ratio"] * Wt
            lt = (Wt - right_margin) - w_pxT
            tt = t0
        w1 = reg["width_ratio"] * W1
        h1 = reg["height_ratio"] * H1
        synth["regions"][key] = {
            "name": reg.get("name", key),
            "scene": reg.get("scene", ""),
            "description": reg.get("description", ""),
            "top_ratio": round(t1 / H1, 6),
            "left_ratio": round(l1 / W1, 6),
            "width_ratio": round(w1 / W1, 6),
            "height_ratio": round(h1 / H1, 6),
        }
        if "rotation" in reg:
            synth["regions"][key]["rotation"] = reg["rotation"]
        wt = reg["width_ratio"] * Wt
        ht = reg["height_ratio"] * Ht
        truth[key] = (lt / Wt, tt / Ht, wt / Wt, ht / Ht)

    tmp = tempfile.NamedTemporaryFile(
        "w", suffix="_1280x800_1.0.json", delete=False, encoding="utf-8"
    )
    json.dump(synth, tmp, ensure_ascii=False)
    tmp.close()
    try:
        # 标准文件(真实或合成)作为第一份标定, 合成第二分辨率为第二份
        calib = [(std_path, data)]
        calib.append((tmp.name, None))
        models, meta = build_models(calib)
        max_err = 0.0
        n_resp = 0
        worst = ("", 0.0)
        for k, m in models.items():
            region, derived = m.predict(Wt, Ht)
            if derived:
                n_resp += 1
            lr_t, tr_t, wr_t, hr_t = truth[k]   # 真值顺序: (left, top, width, height)
            err = max(
                abs(region["left_ratio"] - lr_t),
                abs(region["top_ratio"] - tr_t),
                abs(region["width_ratio"] - wr_t),
                abs(region["height_ratio"] - hr_t),
            )
            if err > worst[1]:
                worst = (k, err)
            max_err = max(max_err, err)
        print("=" * 70)
        print("自检 DEMO (验证线性推断正确性)")
        print("=" * 70)
        print(f"数据源: {src_label}")
        print(f"标定分辨率: [{W0}x{H0}, {W1}x{H1}]  ->  预测: {Wt}x{Ht}")
        print(f"判定为锚定(模型推断)的区域数: {n_resp} / {len(models)}")
        print(f"预测比例 vs 真值 的最大绝对误差: {max_err:.6f}  (最差: {worst[0]})")
        if max_err < 1e-4:
            print("结论: 误差≈0 -> 「2 点线性拟合」可完美恢复响应式布局规律。")
        else:
            print("警告: 误差偏大, 请检查标定数据或锚定假设。")
        print("=" * 70)
    finally:
        os.unlink(tmp.name)


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------
def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return
    cmd = argv[1]
    if cmd == "infer":
        if len(argv) < 3:
            print("用法: infer <file1.json> [file2.json ...]")
            return
        cmd_infer(argv[2:])
    elif cmd == "synth":
        args = argv[2:]
        target = None
        out = None
        paths = []
        i = 0
        while i < len(args):
            a = args[i]
            if a == "--target":
                target = args[i + 1]
                i += 2
            elif a == "--out":
                out = args[i + 1]
                i += 2
            else:
                paths.append(a)
                i += 1
        if not target:
            print("用法: synth <std.json> <res1.json> ... --target WxH [--out file.json]")
            return
        cmd_synth(paths, target, out)
    elif cmd == "demo":
        if len(argv) < 3:
            print("用法: demo <std.json>")
            return
        cmd_demo(argv[2])
    else:
        print(__doc__)


if __name__ == "__main__":
    main(sys.argv)
