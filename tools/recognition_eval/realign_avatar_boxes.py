# -*- coding: utf-8 -*-
"""首发槽位头像标定框程序化重对齐：多帧聚合检测每槽头像真实包围盒，产出新 ratio 提案。

方法（每桶独立）：
  对该桶每帧每槽：以旧框中心扩 1.7x 视野 → 四角采样背景色 → Lab 色差>阈值 mask
  → 连通域（面积最大且宽高比 0.6~1.6、占视野 15%~85%）→ 头像 tight bbox。
  每槽对全帧取中位数聚合 → 新 ratio = bbox 外扩 2% 余量。
产出：exports/avatar_box_diagnosis/realign_proposal.json + 新诊断板（红=旧框 绿=新框）。
不改标定文件；确认后另行写入。
"""
import json
import math
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[2]
BUCKETS = [
    ("2_33", REPO / "assets/config/regions_mobile_2_33(2670x1200).json", 2670.0 / 1200.0),
    ("2_17", REPO / "assets/config/regions_mobile_2_17(2340x1080).json", 2340.0 / 1080.0),
]
SAMPLES = REPO / "tools/recognition_eval/samples/starter_frames"
OUT_DIR = REPO / "exports/avatar_box_diagnosis"
FONT = Path("C:/Windows/Fonts/msyh.ttc")
VIEW = 1.7          # 视野相对旧框最大边的倍数
LAB_TOL = 20        # 背景色差阈值（OpenCV Lab 编码）
PAD = 0.02          # 新框外扩余量比例


def old_box(r, w, h):
    l = int(r["left_ratio"] * w)
    t = int(r["top_ratio"] * h)
    return l, t, l + int(r["width_ratio"] * w), t + int(r["height_ratio"] * h)


def detect_bbox(im, box, view=VIEW):
    """在 box 中心扩展视野内检测头像 tight bbox（相对原图坐标）；失败返回 None。"""
    w, h = im.size
    l, t, r, b = box
    cx, cy = (l + r) // 2, (t + b) // 2
    span = int(max(r - l, b - t) * view)
    ex0, ey0 = max(0, cx - span // 2), max(0, cy - span // 2)
    ex1, ey1 = min(w, cx + span // 2), min(h, cy + span // 2)
    if ex1 - ex0 < 40 or ey1 - ey0 < 40:
        return None
    arr = np.array(im.crop((ex0, ey0, ex1, ey1)).convert("RGB"))
    lab = cv2.cvtColor(arr, cv2.COLOR_RGB2LAB).astype(np.int16)
    # 四角各采 10x10 中位作为背景参考（多帧 UI 背景可能有渐变，取角块均值）
    refs = []
    k = 10
    for (yy, xx) in ((slice(0, k), slice(0, k)), (slice(0, k), slice(-k, None)),
                     (slice(-k, None), slice(0, k)), (slice(-k, None), slice(-k, None))):
        refs.append(np.median(lab[yy, xx].reshape(-1, 3), axis=0))
    dist = np.min(np.stack([np.linalg.norm(lab - ref, axis=2) for ref in refs]), axis=0)
    mask = (dist > LAB_TOL).astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, _, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    best = None
    area_img = mask.size
    for i in range(1, n):
        x, y, ww, hh, area = stats[i]
        ratio = ww / max(hh, 1)
        if not (0.6 <= ratio <= 1.6):
            continue
        if not (0.15 * area_img <= area <= 0.85 * area_img):
            continue
        # 打分：面积大且接近正方形优先（头像为圆形）
        score = area * (1.0 - abs(math.log(ratio)))
        if best is None or score > best[0]:
            best = (score, x, y, ww, hh)
    if best is None:
        return None
    _, x, y, ww, hh = best
    return (ex0 + int(x), ey0 + int(y), int(ww), int(hh))


def median(xs):
    xs = sorted(xs)
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2


def main():
    frames = sorted(SAMPLES.glob("starter_landscape_*.jpg"))
    proposal = {}
    diag_cells = defaultdict(list)  # (bucket, frame_id) -> boards
    f13 = ImageFont.truetype(str(FONT), 13)

    for bname, bpath, bratio in BUCKETS:
        regions = json.loads(bpath.read_text(encoding="utf-8"))["regions"]
        detects = defaultdict(list)  # (side, slot) -> [(frame_id, bbox)]
        my_frames = []
        for f in frames:
            with Image.open(f) as im:
                if abs(im.size[0] / im.size[1] - bratio) > 0.05:
                    continue
                my_frames.append(f.stem)
                w, h = im.size
                for slot in range(1, 7):
                    for side in ("left", "right"):
                        r = regions[f"{side}_pet_{slot}_avatar"]
                        bbox = detect_bbox(im, old_box(r, w, h))
                        if bbox:
                            detects[(side, slot)].append((f.stem, w, h, bbox))
        print(f"bucket {bname}: {len(my_frames)} frames")
        new_regions = {}
        for (side, slot), ds in sorted(detects.items()):
            if len(ds) < 3:
                print(f"  {side}{slot}: 检测样本不足({len(ds)})，保留旧值")
                continue
            # 聚合：各帧 bbox ratio 取中位数
            ls = median([d[3][0] / d[1] for d in ds])
            ts = median([d[3][1] / d[2] for d in ds])
            ws = median([d[3][2] / d[1] for d in ds])
            hs = median([d[3][3] / d[2] for d in ds])
            # 外扩 2% 余量（中心不变）
            ws2, hs2 = ws * (1 + PAD), hs * (1 + PAD)
            new = {"left_ratio": round(ls - (ws2 - ws) / 2, 4),
                   "top_ratio": round(ts - (hs2 - hs) / 2, 4),
                   "width_ratio": round(ws2, 4), "height_ratio": round(hs2, 4)}
            old = regions[f"{side}_pet_{slot}_avatar"]
            key = f"{side}_pet_{slot}_avatar"
            new_regions[key] = new
            dmax = max(abs(new[k] - old[k]) for k in new)
            proposal[f"{bname}:{key}"] = {"old": {k: old[k] for k in new}, "new": new,
                                          "max_delta": round(dmax, 4), "frames": len(ds)}
        # 诊断板：红旧绿新（用该桶第一帧）
        if my_frames:
            f0 = SAMPLES / (my_frames[0] + ".jpg")
            with Image.open(f0) as im:
                w, h = im.size
                cells = []
                for slot in range(1, 7):
                    for side in ("left", "right"):
                        key = f"{side}_pet_{slot}_avatar"
                        r = regions[key]
                        l, t, rr, bb = old_box(r, w, h)
                        cx, cy = (l + rr) // 2, (t + bb) // 2
                        span = int(max(rr - l, bb - t) * VIEW)
                        ex0, ey0 = max(0, cx - span // 2), max(0, cy - span // 2)
                        ex1, ey1 = min(w, cx + span // 2), min(h, cy + span // 2)
                        crop = im.crop((ex0, ey0, ex1, ey1)).convert("RGB").resize(
                            ((ex1 - ex0) * 3, (ey1 - ey0) * 3), Image.LANCZOS)
                        d = ImageDraw.Draw(crop)
                        d.rectangle([(l - ex0) * 3, (t - ey0) * 3, (l - ex0 + rr - l) * 3,
                                     (t - ey0 + bb - t) * 3], outline="red", width=3)
                        if key in new_regions:
                            nr = new_regions[key]
                            nl = int(nr["left_ratio"] * w)
                            nt = int(nr["top_ratio"] * h)
                            nw = int(nr["width_ratio"] * w)
                            nh = int(nr["height_ratio"] * h)
                            d.rectangle([(nl - ex0) * 3, (nt - ey0) * 3,
                                         (nl - ex0 + nw) * 3, (nt - ey0 + nh) * 3],
                                        outline="lime", width=3)
                        cells.append((slot, side, crop))
                cw = 300
                ch = max(c.height for _, _, c in cells) // 3
                board = Image.new("RGB", (cw * 2 + 12, 34 + (ch + 10) * 6), "white")
                d0 = ImageDraw.Draw(board)
                d0.text((8, 6), f"bucket {bname} frame {my_frames[0]}  红=旧框 绿=新提案",
                        fill="black", font=f13)
                for slot, side, big in cells:
                    thumb = big.resize((cw - 8, ch), Image.LANCZOS)
                    gx = 4 if side == "left" else cw + 8
                    gy = 30 + (slot - 1) * (ch + 10)
                    board.paste(thumb, (gx, gy))
                    d0.text((gx + 4, gy + 2), f"{'我方' if side=='left' else '敌方'}{slot}",
                            fill="red", font=f13)
                out = OUT_DIR / f"realign_{bname}.png"
                board.save(out)
                print("board ->", out)

    (OUT_DIR / "realign_proposal.json").write_text(
        json.dumps(proposal, ensure_ascii=False, indent=1), encoding="utf-8")
    big = [k for k, v in proposal.items() if v["max_delta"] > 0.01]
    print(f"提案 {len(proposal)} 槽位，其中偏移>1%的有 {len(big)}：")
    for k in big:
        print(f"  {k}: {proposal[k]['old']} -> {proposal[k]['new']}")


if __name__ == "__main__":
    main()
