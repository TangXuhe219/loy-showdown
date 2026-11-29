# -*- coding: utf-8 -*-
"""生成「昵称槽位人工确认真身」对照板：评估真值中不在图鉴的昵称精灵，裁剪放大+标注模型候选。

产出 exports/nickname_confirm_board.png，供用户目视确认每格真身精灵名。
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[2]
CLASSIFIER_DIR = REPO / "temp_references/avatar_classifier/avatar_classifier"
sys.path.insert(0, str(CLASSIFIER_DIR))
from infer import AvatarRecognizer  # noqa: E402

REGIONS_JSON = REPO / "assets/config/regions_mobile_2_33(2670x1200).json"
LABELS_JSON = REPO / "tools/recognition_eval/labels/starter_frames_labels.json"
FRAMES_DIR = REPO / "tools/recognition_eval/samples/starter_frames"
OUT = REPO / "exports/nickname_confirm_board.png"
# 对齐识别域对照板先例（tools/recognition_eval/make_form_board.py）：内部评估材料用系统微软雅黑，
# 不走客户端字体打包链（华为字体那条偏好约束的是客户端 UI）
FONT = Path("C:/Windows/Fonts/msyh.ttc")

# 人工修真值后仍不在图鉴的昵称（starter_frames_labels.json 2026-10-07 修订后）
NICKNAMES = {"青霜", "魔虚罗", "粘人包", "双光马"}

CELL_W, IMG_W, SCALE = 520, 480, 3
TITLE_H, IMG_H = 34, 300 * SCALE // 3  # 裁剪约 100px 高 → 放大 3x


def slot_box(regions, side, slot, w, h):
    r = regions[f"{side}_pet_{slot}_avatar"]
    left = round(r["left_ratio"] * w)
    top = round(r["top_ratio"] * h)
    return (left, top, left + round(r["width_ratio"] * w), top + round(r["height_ratio"] * h))


def main():
    regions = json.loads(REGIONS_JSON.read_text(encoding="utf-8"))["regions"]
    lb = json.loads(LABELS_JSON.read_text(encoding="utf-8"))
    rec = AvatarRecognizer(CLASSIFIER_DIR / "artifacts")
    f14 = ImageFont.truetype(str(FONT), 15)
    f18 = ImageFont.truetype(str(FONT), 18)

    tasks = []
    for fr in lb["frames"]:
        for side, team in (("left", fr["myTeam"]), ("right", fr["enemyTeam"])):
            for m in team:
                if m["petName"] in NICKNAMES:
                    tasks.append((fr, side, m))

    cell_h = TITLE_H + IMG_H + 96
    board = Image.new("RGB", (CELL_W * len(tasks), cell_h + 56), "white")
    d0 = ImageDraw.Draw(board)
    d0.text((12, 10), "昵称槽位人工确认真身（每格=对局截图原始裁剪 3x 放大；请回复：格子编号 → 真身精灵名）",
            fill="black", font=f18)
    for i, (fr, side, m) in enumerate(tasks):
        with Image.open(FRAMES_DIR / fr["sourceImage"]) as im:
            box = slot_box(regions, side, m["slot"], *im.size)
            crop = im.crop(box).convert("RGB").resize((IMG_W, IMG_H), Image.LANCZOS)
        preds = rec.predict(Image.open(FRAMES_DIR / fr["sourceImage"]), box, top_k=3)["predictions"]
        x0 = i * CELL_W
        d = ImageDraw.Draw(board)
        d.text((x0 + 10, 40), f"#{i+1}  {fr['id'].replace('starter_landscape_','')}帧 "
                f"{'我方' if side=='left' else '敌方'}{m['slot']}号位", fill="#b00", font=f18)
        board.paste(crop, (x0 + 20, 40 + TITLE_H))
        y = 40 + TITLE_H + IMG_H + 8
        d.text((x0 + 10, y), f"记录昵称：{m['petName']}", fill="black", font=f14)
        d.text((x0 + 10, y + 20), "模型候选：", fill="black", font=f14)
        for j, p in enumerate(preds):
            names = "/".join(dict.fromkeys(f"{x['pet_name']}·{x.get('form_name') or '本体'}"
                                           for x in p["identities"][:3]))
            d.text((x0 + 10, y + 40 + j * 18), f"  {names} ({p['score']:.2f})",
                   fill="#08a" if j == 0 else "#666", font=f14)
    board.save(OUT)
    print(f"board -> {OUT} ({len(tasks)} 格)")


if __name__ == "__main__":
    main()
