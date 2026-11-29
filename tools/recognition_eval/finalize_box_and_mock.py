# -*- coding: utf-8 -*-
"""首发界面框尺寸终定 + 两点标定 SOP。

1) 多帧统计：每槽头像内容 bbox 中心相对「新框中心」的偏移分布 → 框尺寸 = 覆盖 p95 偏移 + 10% 容差。
2) 合成模拟帧：底图（实帧槽区填背景）+ 我方头像素材按新框中心摆放（缩放到新框高），
   用户拿它与真实界面并排核对摆放方式。
3) 布局常量：行距/列镜像在 2_33 桶内验证均匀性 → 两点标定公式。
"""
import csv
import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, "tools/recognition_eval")
from realign_avatar_boxes import detect_bbox, old_box  # noqa: E402
from PIL import Image, ImageDraw, ImageFont  # noqa: E402

REPO = Path(".").resolve()
REG_PATH = REPO / "assets/config/regions_mobile_2_33(2670x1200).json"
OUT = REPO / "exports/avatar_box_diagnosis"
TRUTH = REPO / "exports/ml_pack_partner_v2_1/eval_realframes/truth.csv"
SRC_INDEX = {p.name: p for p in (REPO / "exports/ml_pack_partner_v2_1/images").glob("*.webp")}


def main():
    regions = json.loads(REG_PATH.read_text(encoding="utf-8"))["regions"]
    truth = {(t["frame"], t["side"], int(t["slot"])): t
             for t in csv.DictReader(open(TRUTH, encoding="utf-8-sig"))}

    # ---- 1) 内容中心相对新框中心的偏移（px，按帧内槽位聚合） ----
    offsets = defaultdict(list)   # (side) -> [(dx_ratio_of_W, dy_ratio_of_H)]
    sizes = defaultdict(list)     # 内容尺寸（相对 W）
    frames = sorted((REPO / "tools/recognition_eval/samples/starter_frames").glob("*.jpg"))
    for f in frames:
        with Image.open(f) as im:
            if abs(im.size[0] / im.size[1] - 2670 / 1200) > 0.05:
                continue
            w, h = im.size
            for slot in range(1, 7):
                for side in ("left", "right"):
                    r = regions[f"{side}_pet_{slot}_avatar"]
                    l, t, rr, bb = old_box(r, w, h)
                    ccx, ccy = (l + rr) / 2, (t + bb) / 2
                    bbox = detect_bbox(im, (l, t, rr, bb))
                    if not bbox:
                        continue
                    bx, by, bw2, bh2 = bbox
                    bcx, bcy = bx + bw2 / 2, by + bh2 / 2
                    offsets[side].append(((bcx - ccx) / w, (bcy - ccy) / h))
                    sizes[side].append((bw2 / w, bh2 / h))

    def p95(xs):
        xs = sorted(xs)
        return xs[int(len(xs) * 0.95)]

    report = {}
    for side in ("left", "right"):
        dxs = [abs(d[0]) for d in offsets[side]]
        dys = [abs(d[1]) for d in offsets[side]]
        sw = p95([s[0] for s in sizes[side]])
        sh = p95([s[1] for s in sizes[side]])
        report[side] = {
            "n": len(dxs),
            "content_center_offset_max_x": round(max(dxs), 4),
            "content_center_offset_p95_x": round(p95(dxs), 4),
            "content_center_offset_max_y": round(max(dys), 4),
            "content_center_offset_p95_y": round(p95(dys), 4),
            "content_size_p95_w": round(sw, 4),
            "content_size_p95_h": round(sh, 4),
        }
    # 框尺寸建议：半宽 ≥ p95中心偏移 + p95内容半宽 × 1.10
    for side in ("left", "right"):
        r = report[side]
        half_w = (r["content_center_offset_p95_x"] + r["content_size_p95_w"] / 2) * 1.10
        half_h = (r["content_center_offset_p95_y"] + r["content_size_p95_h"] / 2) * 1.10
        r["box_half_w_ratio"] = round(half_w, 4)
        r["box_half_h_ratio"] = round(half_h, 4)
        r["box_ratio_w"] = round(half_w * 2, 4)
        r["box_ratio_h"] = round(half_h * 2, 4)
    print(json.dumps(report, ensure_ascii=False, indent=1))

    # ---- 2) 布局常量（行距均匀性验证） ----
    tops = [regions[f"left_pet_{i}_avatar"]["top_ratio"] + regions[f"left_pet_{i}_avatar"]["height_ratio"] / 2
            for i in range(1, 7)]
    steps = [round(tops[i + 1] - tops[i], 4) for i in range(5)]
    lx = statistics.median(regions[f"left_pet_{i}_avatar"]["left_ratio"] +
                           regions[f"left_pet_{i}_avatar"]["width_ratio"] / 2 for i in range(1, 7))
    rx = statistics.median(regions[f"right_pet_{i}_avatar"]["left_ratio"] +
                           regions[f"right_pet_{i}_avatar"]["width_ratio"] / 2 for i in range(1, 7))
    layout = {"row_centers_y": [round(t, 4) for t in tops], "row_steps": steps,
              "left_col_center_x": round(lx, 4), "right_col_center_x": round(rx, 4),
              "mirror_check": round(1 - lx, 4)}
    print("layout:", json.dumps(layout, ensure_ascii=False))

    # ---- 3) 合成模拟帧（001 帧为底：槽区填背景色 → 贴我方素材） ----
    f0 = REPO / "tools/recognition_eval/samples/starter_frames/starter_landscape_001.jpg"
    im = Image.open(f0).convert("RGB")
    w, h = im.size
    d = ImageDraw.Draw(im)
    for slot in range(1, 7):
        for side in ("left", "right"):
            r = regions[f"{side}_pet_{slot}_avatar"]
            l, t, rr, bb = old_box(r, w, h)
            pad = int((rr - l) * 0.35)
            fill = im.getpixel((max(0, l - pad * 2), max(0, (t + bb) // 2)))
            d.rectangle([max(0, l - pad), max(0, t - pad), min(w, rr + pad), min(h, bb + pad)], fill=fill)
    # 贴素材：truth 001 帧的 12 槽，按框高缩放，中心对齐框中心
    for slot in range(1, 7):
        for side, skey in (("left", "my"), ("right", "enemy")):
            t = truth.get(("starter_landscape_001", skey, slot))
            if not t:
                continue
            r = regions[f"{side}_pet_{slot}_avatar"]
            l, t2, rr, bb = old_box(r, w, h)
            key = (t["pet_name"], t["form_name"])
            mat = next((m for m in csv.DictReader(open(REPO / "exports/ml_pack_partner_v2_1/mapping/manifest.csv", encoding="utf-8-sig"))
                        if (m["pet_name"], m["form_name"]) == key and m["shiny"] == "False"), None)
            if not mat:
                continue
            src = SRC_INDEX.get(mat["label_file"].split("/")[-1])
            if not src:
                continue
            with Image.open(src) as s:
                target_h = bb - t2
                scale = target_h / s.height
                sprite = s.resize((max(1, int(s.width * scale)), target_h), Image.LANCZOS).convert("RGBA")
            cx, cy = (l + rr) // 2, (t2 + bb) // 2
            im.paste(sprite, (cx - sprite.width // 2, cy - sprite.height // 2), sprite)
    im.save(OUT / "mock_frame_233.png")
    print("mock ->", OUT / "mock_frame_233.png")

    (OUT / "box_final_stats.json").write_text(
        json.dumps({"box_stats": report, "layout": layout}, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
