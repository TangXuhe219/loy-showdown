"""UMG → ROI 对账探针（2026-11-14）。

目的（用户口径：「读取游戏里的绘制规则自己确定位置，这才是真正的免标定」）：
判断**哪些画面 ROI 能用游戏自己的 UMG 布局数据算出来**，哪些不能（以及为什么）。

做法：把 `tools/umg_layout_extract.py` 的产物（各资产内逐槽绝对矩形，@1920×1080 设计
像素）与**标定区域表**逐 id 对账——找中心点最近、尺寸比最接近的槽位。
对得上（≤ 容差）⇒ 该 ROI 的「位置」是游戏静态布局钉死的，可以按 UMG 推导；
对不上 ⇒ 该 ROI 由**运行期装配**决定（NRCWidgetLoader 加载 + HorizontalBox/SizeBox/
ScaleBox 自动排布），静态槽位算不出来，必须上自动排布求解或画面自定位。

⚠️ 本探针只出证据表，不写产品配置、不改任何 truth（L1-019/L1-020）。

用法：python tools/umg_roi_probe.py [--region <区域表>] [--tol-px 16] [--json <输出>]
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LAYOUT_DIR = ROOT / "tools" / "_staging" / "umg_layout"
DEFAULT_REGION = ROOT / "assets" / "config" / "regions_pc_1_78(1920x1080).json"
DESIGN_W, DESIGN_H = 1920.0, 1080.0

# 自动排布容器（自身尺寸由子期望尺寸决定，子控件坐标不是绝对位置）
AUTO_PREFIX = re.compile(
    r"^(HorizontalBox|VerticalBox|SizeBox|ScaleBox|WrapBox|Overlay|GridPanel|"
    r"UniformGridPanel|ScrollBox|ArcScrollView|Border|Insets|SafeZone|NRCSafeZone)"
)


def load_layouts():
    out = {}
    for p in sorted(LAYOUT_DIR.glob("*.layout.json")):
        try:
            out[p.name.split(".")[0]] = json.loads(p.read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            print(f"[skip] {p.name}: {e}")
    return out


def load_regions(path: Path):
    d = json.loads(path.read_text(encoding="utf-8"))
    return d.get("regions") or {}


def to_px(ratio):
    l, t, w, h = ratio
    return (l * DESIGN_W, t * DESIGN_H, w * DESIGN_W, h * DESIGN_H)


def kind_of(slot, parent_names):
    """槽位的定位种类：canvas（静态钉死）/ auto（自动排布）/ unknown。"""
    for nm in parent_names:
        if AUTO_PREFIX.match(nm or ""):
            return "auto"
    return "canvas"


def parents_chain(layout, slot):
    """沿 parent_name 上溯（同资产内），返回父名列表。"""
    names = [slot.get("parent_name") or ""]
    seen = set()
    cur = slot
    for _ in range(16):
        pn = cur.get("parent_name")
        if not pn or pn in seen:
            break
        seen.add(pn)
        nxt = None
        for s in layout.get("slots") or []:
            if s.get("child") == pn:
                nxt = s
                break
        if nxt is None:
            break
        names.append(nxt.get("parent_name") or "")
        cur = nxt
    return names


def score(target, rect):
    tl, tt, tw, th = target
    x, y, w, h = rect
    tcx, tcy = tl + tw / 2, tt + th / 2
    cx, cy = x + w / 2, y + h / 2
    dist = ((cx - tcx) ** 2 + (cy - tcy) ** 2) ** 0.5
    size = 0.0
    if tw > 0 and th > 0 and w > 0 and h > 0:
        size = max(w / tw, tw / w, h / th, th / h)
    return dist, size


def main() -> int:
    ap = argparse.ArgumentParser(description="UMG 槽位 vs 标定 ROI 对账")
    ap.add_argument("--region", default=str(DEFAULT_REGION))
    ap.add_argument("--tol-px", type=float, default=16.0)
    ap.add_argument("--json", default=str(LAYOUT_DIR / "roi_match_report.json"))
    args = ap.parse_args()

    layouts = load_layouts()
    regions = load_regions(Path(args.region))
    if not layouts or not regions:
        print("缺输入：layouts=%d regions=%d" % (len(layouts), len(regions)))
        return 2

    rows = []
    for rid, r in sorted(regions.items()):
        if r.get("scene") not in (None, "battle"):
            continue
        if not all(k in r for k in ("left_ratio", "top_ratio", "width_ratio", "height_ratio")):
            continue
        target = to_px((r["left_ratio"], r["top_ratio"], r["width_ratio"], r["height_ratio"]))
        cands = []
        for asset, layout in layouts.items():
            for s in layout.get("slots") or []:
                rect = s.get("rect_px")
                if not rect or len(rect) != 4:
                    continue
                if rect[2] <= 0 or rect[3] <= 0:
                    continue
                dist, size = score(target, rect)
                if size > 3.0:  # 尺寸差 3 倍以上不可能同源
                    continue
                cands.append({
                    "asset": asset,
                    "slot": s.get("slot"),
                    "child": s.get("child"),
                    "parent": s.get("parent_name"),
                    "kind": kind_of(s, parents_chain(layout, s)),
                    "rect_px": [round(v, 1) for v in rect],
                    "dist_px": round(dist, 1),
                    "size_ratio": round(size, 3),
                })
        cands.sort(key=lambda c: (c["dist_px"], abs(c["size_ratio"] - 1.0)))
        best = cands[0] if cands else None
        ok = bool(best and best["dist_px"] <= args.tol_px and best["size_ratio"] <= 1.35
                  and best["kind"] == "canvas")
        rows.append({
            "id": rid,
            "target_px": [round(v, 1) for v in target],
            "best": best,
            "top5": cands[:5],
            "derivable": ok,
        })

    derivable = [r for r in rows if r["derivable"]]
    print("ROI 对账（%s，容差 %.0fpx）" % (Path(args.region).name, args.tol_px))
    print("%-26s %-22s %8s %8s %-6s %s" % ("id", "best(asset/slot)", "dist", "size", "kind", "judge"))
    for r in rows:
        b = r["best"]
        if not b:
            print("%-26s %-22s %8s %8s %-6s %s" % (r["id"], "-", "-", "-", "-", "无候选"))
            continue
        print("%-26s %-22s %8.1f %8.2f %-6s %s" % (
            r["id"],
            ("%s/%s" % (b["asset"].replace("UMG_Battle", "B"), b["child"]))[:22],
            b["dist_px"], b["size_ratio"], b["kind"],
            "✅可推导" if r["derivable"] else "✗不可推导",
        ))
    print("\n可静态推导 %d / %d" % (len(derivable), len(rows)))
    Path(args.json).write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    print("明细 → %s" % args.json)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
