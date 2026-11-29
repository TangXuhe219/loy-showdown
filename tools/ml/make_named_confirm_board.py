# -*- coding: utf-8 -*-
"""生成 named_only 剩余素材的「形态归属人工确认板」（v2，23 张）。

每格：素材图 2x + 编号 + 精灵名 + 文件名 + 建议形态（_fNNNN=图鉴form_id或conf 双通道推导 /
拼音后缀人工直译）+ 该精灵图鉴形态选项。用户看图回复「编号→form_id」完成升格。
产出 exports/named_form_confirm_board.png。
"""
import csv
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[2]
NAMED_CSV = REPO / "exports/ml_avatar_pack_v2/audit/named_only_manifest.csv"
PACK_DIR = REPO / "exports/ml_avatar_pack_v2/images_named_only"
PETS_JSON = REPO / "assets/seed_data/pets.json"
OUT = REPO / "exports/named_form_confirm_board.png"
FONT = Path("C:/Windows/Fonts/msyh.ttc")

# 拼音后缀人工直译（stem 后缀 → 图鉴 form_id）；由人翻译，最终以用户看图确认为准
SUFFIX_HINTS = {
    "ciluntuo_shangxiandeyangzi": 378,   # 刺轮砣·上弦的样子
    "lanniao_xiatiandeyangzi": 50,       # 岚鸟·夏天的样子
    "jingshiwo_xingcailiushideyangzi": 87,  # 晶石蜗·星彩榴石的样子
    "haizhizhi_bilanshanhu": 347,        # 海枝枝·碧蓝珊瑚
    "bengbengzhongzi_caiyuqiu": 133,     # 蹦蹦种子·彩玉球形态
    "bengbenghua_caiyuqiu": 141,         # 蹦蹦花·彩玉球形态
    "bengbengcao_caiyuqiu": 138,         # 蹦蹦草·彩玉球形态
}

CELL_W, IMG_H, SCALE = 420, 200, 2
TITLE_H, TEXT_H, MARGIN = 34, 132, 8


def main():
    pets = json.loads(PETS_JSON.read_text(encoding="utf-8"))["pets"]
    forms_by_pet = {}
    for fam in pets:
        for f in fam["forms"]:
            forms_by_pet.setdefault(f["pet_name"], []).append(f)
    rows = list(csv.DictReader(open(NAMED_CSV, encoding="utf-8-sig")))
    f13 = ImageFont.truetype(str(FONT), 13)
    f17 = ImageFont.truetype(str(FONT), 17)

    cols = 4
    cell_h = TITLE_H + IMG_H + TEXT_H
    n = len(rows)
    import math
    grid_h = math.ceil(n / cols)
    board = Image.new("RGB", (CELL_W * cols, 46 + cell_h * grid_h), "white")
    d0 = ImageDraw.Draw(board)
    d0.text((12, 8), "named 素材形态归属确认（每格 2x 放大；回复「编号→form_id」或「编号→无」即图鉴无此形态）",
            fill="black", font=f17)

    for i, r in enumerate(rows):
        pet = r["pet_name"]
        stem = r["source_file"].split("/")[-1].replace(".webp", "")
        norm = stem.replace("headicon_256_", "headicon_", 1)
        forms = forms_by_pet.get(pet, [])
        # 建议：_fNNNN → 先试本精灵 form_id 唯一匹配，再试 conf 唯一匹配
        suggest, why = "", ""
        fnum = ""
        for part in norm.split("_"):
            if part.startswith("f") and part[1:].isdigit():
                fnum = part[1:]
        if fnum:
            hit = [f for f in forms if str(f["id"]) == fnum]
            if not hit:
                hit = [f for f in forms if str(f.get("game_base_conf_id")) == fnum]
            if len(hit) == 1:
                suggest, why = f"{hit[0]['id']}={hit[0]['form_name'] or '本体'}", f"f{fnum} 唯一命中"
        if not suggest:
            for suf, fid in SUFFIX_HINTS.items():
                if norm.endswith(suf):
                    hit = [f for f in forms if f["id"] == fid]
                    if len(hit) == 1:
                        suggest, why = f"{fid}={hit[0]['form_name'] or '本体'}", "拼音后缀直译"
                    break
        opts = " / ".join(f"{f['id']}={f['form_name'] or '本体'}" for f in forms) or "图鉴未收录此精灵"

        img = Image.open(PACK_DIR / r["label_file"].split("/")[-1]).convert("RGB")
        img = img.resize ((int(img.width * SCALE * (256 / max(img.width, 1))), IMG_H), Image.LANCZOS)
        img = img.crop((0, 0, min(img.width, CELL_W - 2 * MARGIN), IMG_H))
        x0, y0 = (i % cols) * CELL_W, 46 + (i // cols) * cell_h
        d = ImageDraw.Draw(board)
        d.text((x0 + 8, y0), f"#{i+1} {pet}   建议: {suggest or '看图定'} ({why})"
               if why else f"#{i+1} {pet}   建议: 看图定", fill="#b00" if suggest else "#555", font=f13)
        board.paste(img, (x0 + MARGIN, y0 + TITLE_H))
        d.text((x0 + 8, y0 + TITLE_H + IMG_H + 4), stem[:52], fill="#08a", font=f13)
        d.text((x0 + 8, y0 + TITLE_H + IMG_H + 22), f"选项: {opts[:50]}", fill="black", font=f13)
        if len(opts) > 50:
            d.text((x0 + 8, y0 + TITLE_H + IMG_H + 40), f"      {opts[50:100]}", fill="black", font=f13)
    board.save(OUT)
    print(f"board -> {OUT} ({n} 格)")


if __name__ == "__main__":
    main()
