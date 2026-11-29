#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""HUD 锚点机检 —— C 形态（低遮挡块）离线几何验证（`docs/契约_悬浮助手C_HUD_v1.md` §5.2）。

判据（缺一不算过）：
  1. 总面积 ≤ 8% 屏（budget.total_max_pct；按场景分别算——4 技能局与 7 技能局是互斥场景）
  2. 单块面积 ≤ 2.5% 屏（budget.block_max_pct）
  3. 与 `protected` 区域重叠 == 0 px2（全局 `allow_overlap` + 块级 `allow` 之外）
  4. 声明 `exclusive`（同域互斥 UI）的必须同时写 `gate`，否则 FAIL（互斥不得静默）

做法：读固定的 `assets/config/hud_layout_android.json` + 全部 `assets/config/regions_mobile_*.json`，
按契约 §3.2 唯一公式把「锚 + 位移」解析成像素矩形（与 Android `RegionConfigLoader.snapFamily`
同口径：每一档 × 每个战斗场景都要过），逐块算面积与重叠。

用法（**不接受路径参数**：输入位置固定，防被当成任意文件读写器）：
  python -I tools/hud_anchor_check.py              # 人读输出
  python -I tools/hud_anchor_check.py --json       # 追加机读 JSON（stdout）
  python -I tools/hud_anchor_check.py --quiet      # 仅结论行

退出码：0 = 全档全场景 PASS；1 = 有 FAIL；2 = 输入缺失/解析失败。

✅ 符合 L1-007/008（几何来自数据文件，脚本零硬编码坐标）、L1-019（未知即 FAIL，不猜）、
   L2-004（纯函数 + CLI，可脱离 Android 单测）
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_DIR = os.path.join(REPO, "assets", "config")
LAYOUT_FILE = os.path.join(CONFIG_DIR, "hud_layout_android.json")

DESIGN_H = 1080.0  # 设计空间短边；缩放 s = 实际短边 / 该值

# 战斗场景（标定文件 scene 字段）：4 技能局 / 7 技能局，互斥
SCENES = ["battle", "battle_7skills"]


def scene_prefix(scene):
    """场景 → 标定 id 前缀（battle_7skills 的 id 带 battle7_ 前缀）。"""
    return "battle7_" if scene == "battle_7skills" else ""


def load_families():
    """加载 assets/config/regions_mobile_*.json（固定目录，无外部输入）。"""
    out = []
    for path in sorted(glob.glob(os.path.join(CONFIG_DIR, "regions_mobile_*.json"))):
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        m = re.search(r"\((\d+)x(\d+)\)", os.path.basename(path))
        if not m:
            print(f"[warn] 文件名无分辨率，跳过: {os.path.basename(path)}", file=sys.stderr)
            continue
        w, h = int(m.group(1)), int(m.group(2))
        out.append({"name": os.path.basename(path), "w": max(w, h), "h": min(w, h),
                    "regions": data.get("regions") or {}})
    return out


def region_rect(family, rid):
    """标定区域 → 像素矩形 (x, y, w, h)；不存在返回 None。"""
    r = family["regions"].get(rid)
    if not r:
        return None
    W, H = family["w"], family["h"]
    return (r["left_ratio"] * W, r["top_ratio"] * H,
            r["width_ratio"] * W, r["height_ratio"] * H)


def expand_ids(family, ids, scene=None):
    """把 `skill_{n}_name` 模板展开成该家族真实存在的 id（n=1..9）。

    `scene` 非空时只取该场景的 id（battle → 无前缀；battle_7skills → battle7_ 前缀），
    避免 4/7 两套区域被同时计入（否则面积与重叠都会双算）。
    """
    out = []
    for rid in ids:
        if "{n}" not in rid:
            if rid in family["regions"]:
                out.append(rid)
            continue
        prefixes = [scene_prefix(scene)] if scene else ["", "battle7_"]
        for prefix in prefixes:
            for n in range(1, 10):
                cand = prefix + rid.replace("{n}", str(n))
                if cand in family["regions"]:
                    out.append(cand)
    return out


def clamp(rect, W, H):
    x, y, w, h = rect
    return (min(max(x, 0.0), max(W - w, 0.0)), min(max(y, 0.0), max(H - h, 0.0)), w, h)


def resolve_rects(block, family, scale, scene, size=None):
    """块 → 矩形列表 [(x, y, w, h, 来源)]；`mode=each` 每命中一个区域产出一个矩形。

    `size` 非空时覆盖 block["size"]（用于折叠/展开两态校验）。
    """
    W, H = family["w"], family["h"]
    size = size if size is not None else (block.get("size") or {})
    w = size.get("w", 0) * scale
    h = size.get("h", 0) * scale
    inset = block.get("inset", 0) * scale
    anchor = block.get("anchor") or {}

    if anchor.get("mode") == "each":
        tmpl = anchor.get("region")
        if not tmpl:
            return None, "mode=each 缺 region 模板"
        out = []
        for rid in expand_ids(family, [tmpl], scene):
            rr = region_rect(family, rid)
            if rr is None:
                continue
            x, y, rw, rh = rr
            rect = (x - inset, y - inset, rw + 2 * inset, rh + 2 * inset) if not size else (x, y, max(w, rw), max(h, rh))
            out.append((*clamp(rect, W, H), rid))
        if not out:
            return None, f"mode=each 未匹配到区域: {tmpl}"
        return out, None

    region = anchor.get("region")
    if region:
        rr = region_rect(family, region)
        if rr is None:
            return None, f"锚区域缺失: {region}"
        rx, ry, rw, rh = rr
        side = anchor.get("side", "left")
        dx = anchor.get("dx", 0) * scale
        dy = anchor.get("dy", 0) * scale
        if side == "right":
            x = rx + rw + dx
        elif side == "left":
            x = rx - dx - w
        else:
            return None, f"未知 side: {side}"
        return [(*clamp((x, ry + dy, w, h), W, H), region)], None

    abs_ = anchor.get("abs")
    if not abs_:
        return None, "块既无 region 也无 abs"
    if "right" in abs_:
        x = W - abs_["right"] * scale - w
        y = abs_.get("top", 0) * scale
    elif "cx" in abs_:
        x = abs_["cx"] * W - w / 2.0
        y = abs_["cy"] * H - h / 2.0
    elif "x" in abs_:
        x = abs_["x"] * scale
        y = abs_["y"] * scale
    else:
        return None, "abs 既无 right/cx/x"
    return [(*clamp((x, y, w, h), W, H), "abs")], None


def overlap(a, b):
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ox = min(ax + aw, bx + bw) - max(ax, bx)
    oy = min(ay + ah, by + bh) - max(ay, by)
    return ox * oy if ox > 0 and oy > 0 else 0.0


def gap_px(a, b):
    """两矩形最短分离距离（相交返回 0）。"""
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    dx = max(bx - (ax + aw), ax - (bx + bw), 0.0)
    dy = max(by - (ay + ah), ay - (by + bh), 0.0)
    return (dx * dx + dy * dy) ** 0.5


def check_scene(layout, family, scene):
    W, H = family["w"], family["h"]
    screen = float(W * H)
    scale = H / DESIGN_H
    budget = layout.get("budget") or {}
    total_max = float(budget.get("total_max_pct", 8.0))
    # 分档：收起态（默认）≤8%；展开态（用户主动展开印记/技能池）≤11%（同行约 12%）
    total_max_expanded = float(budget.get("total_max_pct_expanded", total_max))
    block_max = float(budget.get("block_max_pct", 2.5))
    margin_dp = float(budget.get("margin_dp", 8))
    allow_global = layout.get("allow_overlap") or []
    protected_all = expand_ids(family, layout.get("protected") or [], scene)
    momentary = set(expand_ids(family, layout.get("momentary") or [], scene))

    blocks, block_index, fails, warns, infos = [], {}, [], [], []
    state_totals = {}
    for state in ("collapsed", "expanded"):
        total_px = 0.0
        for block in layout.get("blocks") or []:
            if block.get("enabled") is False:
                continue
            if block.get("scene") and block["scene"] != scene:
                continue
            size = block.get("expanded_size") if state == "expanded" else None
            if state == "expanded" and not size:
                size = block.get("size")
            rects, err = resolve_rects(block, family, scale, scene, size)
            if rects is None:
                fails.append(f"{block['id']}: {err}")
                continue
            allow = set(expand_ids(family, allow_global + (block.get("allow") or []), scene))
            exclusive = set(expand_ids(family, block.get("exclusive") or [], scene))
            gate = block.get("gate") or ""
            if exclusive and not gate:
                fails.append(f"{block['id']}: 声明了互斥区但未写 gate（互斥不得静默）")
            margin_exempt = bool(block.get("margin_exempt"))
            protected = [p for p in protected_all if p not in allow and p not in exclusive]

            group_px = 0.0
            entries = []
            for x, y, w, h, src in rects:
                rect = (x, y, w, h)
                area_pct = (w * h) / screen * 100.0
                group_px += w * h
                hits = []
                for rid in protected:
                    rr = region_rect(family, rid)
                    if rr is None:
                        continue
                    ov = overlap(rect, rr)
                    if ov > 0:
                        hits.append((rid, ov, 0.0))
                    elif not margin_exempt:
                        g = gap_px(rect, rr)
                        if g < margin_dp:
                            hits.append((rid, 0.0, g))
                excl_hits = [(rid, overlap(rect, region_rect(family, rid)))
                             for rid in exclusive if region_rect(family, rid) is not None
                             and overlap(rect, region_rect(family, rid)) > 0]
                mom_hits = [(rid, overlap(rect, region_rect(family, rid)))
                            for rid in momentary if region_rect(family, rid) is not None
                            and overlap(rect, region_rect(family, rid)) > 0]
                state_tag = f"#{state}" if block.get("expanded_size") else ""
                tag = block["id"] + state_tag + (f"[{src}]" if len(rects) > 1 else "")
                for rid, ov, g in hits:
                    if ov > 0:
                        fails.append(f"{tag}: 与保护区 {rid} 重叠 {ov:.0f}px2")
                    else:
                        warns.append(f"{tag}: 与保护区 {rid} 间距 {g:.1f}px < {margin_dp}dp")
                for rid, ov in excl_hits:
                    infos.append(f"{tag}: 与 {rid} 同域互斥（gate={gate}，{ov:.0f}px2）")
                for rid, ov in mom_hits:
                    infos.append(f"{tag}: 覆盖瞬时 UI {rid}（{ov:.0f}px2，允许——动画类，同行同款取舍）")
                entries.append({
                    "state": state, "source": src, "rect": [round(v, 1) for v in rect],
                    "area_pct": round(area_pct, 3),
                    "protected_hits": [{"region": r, "overlap_px2": round(o, 1), "gap_px": round(g, 1)}
                                       for r, o, g in hits],
                    "exclusive_hits": [{"region": r, "overlap_px2": round(o, 1)} for r, o in excl_hits],
                    "momentary_hits": [{"region": r, "overlap_px2": round(o, 1)} for r, o in mom_hits],
                })
            group_pct = group_px / screen * 100.0
            total_px += group_px
            if group_pct > block_max:
                fails.append(f"{block['id']}{state_tag}: 单块合计 {group_pct:.2f}% > {block_max}%")
            if block["id"] not in block_index:
                block_index[block["id"]] = {"id": block["id"], "rects": [], "area_pct": 0.0}
                blocks.append(block_index[block["id"]])
            entry = block_index[block["id"]]
            entry["rects"].append({"state": state, "size_pct": round(group_pct, 3),
                                   "detail": entries})
            entry["area_pct"] = max(entry["area_pct"], round(group_pct, 3))
        state_totals[state] = total_px / screen * 100.0

    total_pct = state_totals.get("collapsed", 0.0)
    total_expanded = state_totals.get("expanded", total_pct)
    if total_pct > total_max:
        fails.append(f"总面积（收起态）{total_pct:.2f}% > {total_max}%")
    if total_expanded > total_max_expanded:
        fails.append(f"总面积（展开态）{total_expanded:.2f}% > {total_max_expanded}%")

    return {
        "family": family["name"], "scene": scene, "screen": [W, H], "scale": round(scale, 4),
        "total_area_pct": round(total_pct, 3),
        "state_totals": {k: round(v, 3) for k, v in state_totals.items()},
        "blocks": blocks,
        "fails": sorted(set(fails)), "warns": sorted(set(warns)), "infos": sorted(set(infos)),
        "verdict": "pass" if not fails else "fail",
    }


def main():
    ap = argparse.ArgumentParser(description="HUD 锚点机检（C 形态）")
    ap.add_argument("--json", action="store_true", help="追加机读 JSON 到 stdout")
    ap.add_argument("--quiet", action="store_true", help="仅输出结论行")
    ap.add_argument("--emit", action="store_true",
                    help="把解析后的块矩形写到 tools/_out/hud/resolved_layout.json（供帧叠加预览）")
    args = ap.parse_args()

    if not os.path.isfile(LAYOUT_FILE):
        print("[error] 布局文件缺失: assets/config/hud_layout_android.json", file=sys.stderr)
        return 2
    try:
        with open(LAYOUT_FILE, "r", encoding="utf-8") as f:
            layout = json.load(f)
    except Exception as e:  # noqa: BLE001 —— CLI 入口，报错即退
        print(f"[error] 布局解析失败: {e}", file=sys.stderr)
        return 2

    families = load_families()
    if not families:
        print("[error] assets/config 下无 regions_mobile_*.json", file=sys.stderr)
        return 2

    reports = [check_scene(layout, fam, scene) for fam in families for scene in SCENES]
    overall = "pass" if all(r["verdict"] == "pass" for r in reports) else "fail"

    if not args.quiet:
        for r in reports:
            print(f"== {r['family']} · {r['scene']}  {r['screen'][0]}x{r['screen'][1]}  s={r['scale']}")
            for b in r["blocks"]:
                states = "/".join(f"{s['state']}={s['size_pct']:.2f}%" for s in b["rects"])
                print(f"   {b['id']:<14} {states}")
                for st in b["rects"]:
                    for e in st["detail"]:
                        x, y, w, h = e["rect"]
                        tail = f"  ← {e['source']}" if len(st["detail"]) > 1 else ""
                        print(f"       [{e['state']}] ({x:7.1f},{y:6.1f}) {w:6.0f}x{h:5.0f}"
                              f"  {e['area_pct']:.2f}%{tail}")
                        for hit in e["protected_hits"]:
                            kind = (f"重叠 {hit['overlap_px2']:.0f}px2" if hit["overlap_px2"] > 0
                                    else f"间距 {hit['gap_px']:.1f}px")
                            print(f"           ! {hit['region']}: {kind}")
            print(f"   合计（最坏态）{r['total_area_pct']:.2f}%  "
                  f"[收 {r['state_totals'].get('collapsed', 0):.2f} / 展 {r['state_totals'].get('expanded', 0):.2f}]"
                  f"  判定 {r['verdict'].upper()}")
            for f in r["fails"]:
                print(f"   FAIL  {f}")
            for w in r["warns"]:
                print(f"   WARN  {w}")
            for i in r["infos"]:
                print(f"   INFO  {i}")
            print()

    print(f"总体判定: {overall.upper()}")
    if args.emit:
        out_dir = os.path.join(REPO, "tools", "_out", "hud")
        os.makedirs(out_dir, exist_ok=True)
        out_path = os.path.join(out_dir, "resolved_layout.json")
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump({"schema": "hud_resolved/v1", "reports": reports}, f,
                      ensure_ascii=False, indent=2)
        print("已写出: tools/_out/hud/resolved_layout.json")
    if args.json:
        print(json.dumps({"schema": "hud_anchor_check/v1",
                          "layout": "assets/config/hud_layout_android.json",
                          "overall": overall, "reports": reports}, ensure_ascii=False, indent=2))
    return 0 if overall == "pass" else 1


if __name__ == "__main__":
    sys.exit(main())
