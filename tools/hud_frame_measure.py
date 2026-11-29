#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""HUD 标定对账 —— 在**本机原生帧**上验证 `regions_mobile_*` 的锚点比例（契约 §4.4 的「换算校验」）。

做什么：
  1. 读 `tools/_out/hud/<frame>`（原生分辨率、未缩放的对局帧）；
  2. 按帧宽高比吸附 mobile 家族（与 Android `RegionConfigLoader.snapFamily` 同口径）；
  3. 把该场景的锚点 ROI 按比例画到帧上，并输出每个区域的像素矩形与比例；
  4. 产出 `annotated_<frame>.png`（框叠加图）供人工确认「框有没有落在对应 UI 上」。

用法（**只接受文件名**，目录固定，禁止路径穿越）：
  python -I tools/hud_frame_measure.py --frame frame_now.png --scene battle
  python -I tools/hud_frame_measure.py --frame f.png --scene battle_7skills --ids ally_hp_percent,skill_1_damage

退出码：0 = 正常输出；2 = 输入错误。

✅ 符合 L1-019（实测优先、不猜）、L2-004（纯函数 + CLI，可脱离 Android）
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
FRAME_DIR = os.path.join(REPO, "tools", "_out", "hud")

# 与 Android 端一致的 mobile 家族（宽高比真值 → 资产）
MOBILE_FAMILIES = [(2670.0 / 1200.0, "regions_mobile_2_33(2670x1200).json"),
                   (2340.0 / 1080.0, "regions_mobile_2_17(2340x1080).json")]

# 对账关注的锚点（HUD 用到的全部）
HUD_IDS = [
    "ally_pet_avatar", "ally_pet_name", "ally_hp_percent", "ally_pet_energy", "ally_pet_alive_indicator",
    "enemy_pet_avatar", "enemy_pet_name", "enemy_hp_percent", "enemy_pet_energy", "enemy_pet_alive_indicator",
    "skill_{n}_damage", "skill_{n}_name",
    "Skill_button", "replace_button", "escape_button", "Power_Concentrate_Button",
    "enemy_jini_status_area", "ally_jini_status_area",
]


def safe_frame(name: str) -> str:
    """只允许纯文件名（无分隔符/上跳），落在固定目录内。"""
    if not re.fullmatch(r"[A-Za-z0-9_.\-]+", name or ""):
        raise ValueError("frame 只接受纯文件名（字母/数字/_.-）")
    path = os.path.join(FRAME_DIR, name)
    if os.path.dirname(os.path.realpath(path)) != os.path.realpath(FRAME_DIR):
        raise ValueError("frame 必须位于 tools/_out/hud/")
    if not os.path.isfile(path):
        raise ValueError(f"帧不存在: tools/_out/hud/{name}")
    return path


def load_family(w, h):
    aspect = max(w, h) / min(w, h)
    best = min(MOBILE_FAMILIES, key=lambda kv: abs(kv[0] - aspect))
    path = os.path.join(CONFIG_DIR, best[1])
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    return best[1], data, abs(best[0] - aspect)


def expand(ids, regions, scene_prefix):
    out = []
    for rid in ids:
        if "{n}" not in rid:
            if rid in regions:
                out.append(rid)
            continue
        for n in range(1, 10):
            cand = scene_prefix + rid.replace("{n}", str(n))
            if cand in regions:
                out.append(cand)
    return out


def main():
    ap = argparse.ArgumentParser(description="在原生帧上对账标定 ROI")
    ap.add_argument("--frame", required=True, help="tools/_out/hud/ 下的文件名")
    ap.add_argument("--scene", default="battle", choices=["battle", "battle_7skills"])
    ap.add_argument("--ids", default="", help="逗号分隔的锚点 id（默认 HUD 全集）")
    ap.add_argument("--blocks", action="store_true",
                    help="叠加 HUD 块矩形（读 tools/_out/hud/resolved_layout.json，先跑 hud_anchor_check --emit）")
    args = ap.parse_args()

    try:
        from PIL import Image, ImageDraw
    except Exception as e:  # noqa: BLE001
        print(f"[error] 需要 Pillow: {e}", file=sys.stderr)
        return 2
    try:
        frame_path = safe_frame(args.frame)
    except ValueError as e:
        print(f"[error] {e}", file=sys.stderr)
        return 2

    im = Image.open(frame_path).convert("RGB")
    W, H = im.size
    if W < H:  # 与端上同口径：竖屏帧顺时针 90° 归一到横屏标定空间
        im = im.rotate(-90, expand=True)
        W, H = im.size
        print(f"[info] 帧为竖屏原始方向，已顺时针旋转到横屏标定空间 {W}x{H}")

    fam_name, fam, aspect_err = load_family(W, H)
    regions = fam.get("regions") or {}
    prefix = "battle7_" if args.scene == "battle_7skills" else ""

    ids = [s.strip() for s in args.ids.split(",") if s.strip()] or HUD_IDS
    ids = expand(ids, regions, prefix)

    draw = ImageDraw.Draw(im, "RGBA")
    print(f"帧: {args.frame}  {W}x{H}  aspect={W / H:.4f}")
    print(f"吸附家族: {fam_name}  (宽高比偏差 {aspect_err:.4f})  场景: {args.scene}")
    print(f"{'id':<32}{'rect(x,y,w,h)':<30}{'ratio(l,t,w,h)'}")
    for rid in ids:
        r = regions.get(rid)
        if not r:
            print(f"{rid:<32}{'— 未标定':<30}")
            continue
        l, t, w, h = r["left_ratio"], r["top_ratio"], r["width_ratio"], r["height_ratio"]
        x0, y0 = int(l * W), int(t * H)
        x1, y1 = int((l + w) * W), int((t + h) * H)
        print(f"{rid:<32}{f'({x0},{y0},{x1 - x0},{y1 - y0})':<30}"
              f"{f'{l:.4f},{t:.4f},{w:.4f},{h:.4f}'}")
        color = (0, 255, 120, 70) if rid.endswith(("_damage", "_name")) else (255, 60, 60, 70)
        rot = r.get("rotation", 0.0) or 0.0
        if abs(rot) > 0.01:
            # 倾斜元素（技能栏/待出战列）：按标定 rotation 画**旋转四边形**，
            # 否则外接矩形看起来"多出一大块"，无法判断是否真的压住数字。
            import math
            cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
            hw, hh = (x1 - x0) / 2.0, (y1 - y0) / 2.0
            th = math.radians(rot)
            cs, sn = math.cos(th), math.sin(th)
            pts = []
            for dx, dy in ((-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)):
                pts.append((cx + dx * cs - dy * sn, cy + dx * sn + dy * cs))
            draw.polygon(pts, fill=color, outline=(255, 255, 255, 220))
            draw.line(pts + [pts[0]], fill=(255, 255, 255, 220), width=2)
        else:
            draw.rectangle([x0, y0, x1, y1], fill=color, outline=(255, 255, 255, 220), width=2)
        draw.text((x0 + 4, y0 + 2), (rid.replace(prefix, "") + (f" {rot:+.0f}°" if abs(rot) > 0.01 else "")),
                  fill=(255, 255, 255, 255))

    if args.blocks:
        import json as _json
        rp = os.path.join(FRAME_DIR, "resolved_layout.json")
        if not os.path.isfile(rp):
            print("[warn] 缺 resolved_layout.json，先跑 hud_anchor_check --emit", file=sys.stderr)
        else:
            with open(rp, "r", encoding="utf-8") as f:
                resolved = _json.load(f)
            rep = next((r for r in resolved["reports"]
                        if r["scene"] == args.scene and abs(r["screen"][0] - W) < 2), None)
            if rep is None:
                print(f"[warn] resolved_layout 无 {args.scene} @ {W}x{H} 的记录", file=sys.stderr)
            else:
                print("\nHUD 块落位（collapsed 态）:")
                for b in rep["blocks"]:
                    for st in b["rects"]:
                        if st["state"] != "collapsed":
                            continue
                        for e in st["detail"]:
                            x, y, w, h = [int(v) for v in e["rect"]]
                            print(f"  {b['id']:<14}({x},{y},{w},{h})")
                            draw.rectangle([x, y, x + w, y + h],
                                           fill=(40, 120, 255, 60), outline=(80, 200, 255, 240), width=2)
                            draw.text((x + 4, y + 2), b["id"], fill=(180, 235, 255, 255))

    out_name = "annotated_" + os.path.splitext(args.frame)[0] + ".png"
    out_path = os.path.join(FRAME_DIR, out_name)
    im.save(out_path)
    print(f"\n叠加图: tools/_out/hud/{out_name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
