# -*- coding: utf-8 -*-
"""首发槽位头像标定框诊断板：裁当前框+周边余量，红线画当前框边界，
用于判断头像是否被切、往哪个方向偏，指导 regions_mobile_*.json 调参。

每帧一张板：6 行（行=槽位 1..6）x 2 列（左我方 / 右敌方），
每格 = 当前框扩 1.6 倍视野的放大图 + 红线当前框边界。
用法：python tools/recognition_eval/diagnose_avatar_boxes.py [--frames 001,013]
"""
import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[2]
BUCKETS = [
    (REPO / "assets/config/regions_mobile_2_33(2670x1200).json", 2670.0 / 1200.0),
    (REPO / "assets/config/regions_mobile_2_17(2340x1080).json", 2340.0 / 1080.0),
]
SAMPLES = REPO / "tools/recognition_eval/samples/starter_frames"
OUT = REPO / "exports/avatar_box_diagnosis"
FONT = Path("C:/Windows/Fonts/msyh.ttc")
CELL_W = 300
SCALE = 3


def snap_bucket(w, h):
    ratio = w / h
    return min(BUCKETS, key=lambda b: abs(b[1] - ratio))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", default="001,013")
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    f13 = ImageFont.truetype(str(FONT), 13)

    for fid in [x.strip() for x in args.frames.split(",") if x.strip()]:
        src = next(SAMPLES.glob(f"starter_landscape_{fid}.jpg"), None)
        if src is None:
            print("no frame:", fid)
            continue
        with Image.open(src) as im_probe:
            w, h = im_probe.size
        regions = json.loads(snap_bucket(w, h)[0].read_text(encoding="utf-8"))["regions"]

        cells = []  # (slot, side, big_image)
        for slot in range(1, 7):
            for side in ("left", "right"):
                r = regions[f"{side}_pet_{slot}_avatar"]
                # Android toCalibRect 口径：ratio*边长截断取整
                l = int(r["left_ratio"] * w)
                t = int(r["top_ratio"] * h)
                bw = int(r["width_ratio"] * w)
                bh = int(r["height_ratio"] * h)
                cx, cy = l + bw // 2, t + bh // 2
                span = int(max(bw, bh) * 1.6)
                ex0 = max(0, cx - span // 2)
                ey0 = max(0, cy - span // 2)
                ex1 = min(w, cx + span // 2)
                ey1 = min(h, cy + span // 2)
                with Image.open(src) as im:
                    crop = im.crop((ex0, ey0, ex1, ey1)).convert("RGB")
                big = crop.resize((crop.width * SCALE, crop.height * SCALE), Image.LANCZOS)
                d = ImageDraw.Draw(big)
                d.rectangle([(l - ex0) * SCALE, (t - ey0) * SCALE,
                             (l - ex0 + bw) * SCALE, (t - ey0 + bh) * SCALE],
                            outline="red", width=3)
                cells.append((slot, side, big, (ex0, ey0)))

        cell_h = max(b.height for _, _, b, _ in cells)
        board = Image.new("RGB", (CELL_W * 2 + 12, 34 + cell_h // SCALE * 6 + 60), "white")
        d0 = ImageDraw.Draw(board)
        d0.text((8, 6), f"frame {fid} ({w}x{h})  红线=当前标定框边界（视野为框外扩1.6倍）",
                fill="black", font=f13)
        thumb_h = cell_h // SCALE
        for slot, side, big, _ in cells:
            thumb = big.resize((CELL_W - 8, thumb_h), Image.LANCZOS)
            gx = 4 if side == "left" else CELL_W + 8
            gy = 30 + (slot - 1) * (thumb_h + 10)
            board.paste(thumb, (gx, gy))
            d0.text((gx + 4, gy + 2), f"{'我方' if side == 'left' else '敌方'}{slot}", fill="red", font=f13)
        out = OUT / f"boxes_{fid}.png"
        board.save(out)
        print("board ->", out)


if __name__ == "__main__":
    main()
