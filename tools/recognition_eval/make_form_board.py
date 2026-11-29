"""多形态精灵判形对照板（formName 真值判读辅助）。

用途
----
针对 labels 里「我方出现、模板库存在多形态、且尚未填 formName」的精灵，逐个生成一张对照板：
    上排 = 该精灵在所有帧中出现过的槽位头像裁剪（标签：帧号-槽位）
    下排 = head_phash_index 中该精灵各形态的 head_big 资产（标签：形态名）
供肉眼比对，产出 tools/recognition_eval/labels/starter_frames_labels.json 的 formName 真值草稿。

口径
----
- 槽位裁剪复用 make_slot_montage 的标定逻辑（按帧分辨率吸附 regions_mobile_*.json + toCalibRect 截断语义）。
- 形态清单只取 assetPath 含 /head_big/ 的条目（head/ 下是重复的小图，避免干扰）。
- 库内存在「默认形态 form="" 与某具名形态共用同一 assetPath」的孪生情形，视觉上不可分；
  此类形态在标签后追加「⚠同图」提示，判读时不得据此唯一确定形态。
- 只读样本与数据文件，输出写到 temp_references/samples/_form_boards/（.gitignore 排除）。

    --cell 控制单元格尺寸：默认 168 会把真机裁剪降采样到 168px；判形若需肉眼抠细节，
    传更大的 --cell（如 1024）即可让裁剪按**原生分辨率**落板（不降采样），
    配合 --zoom N 再整数倍放大（LANCZOS，仅便于观察，不增加信息量）。

用法
----
    python tools/recognition_eval/make_form_board.py [--pets 化蝶,鸭吉吉] [--include-filled]
    python tools/recognition_eval/make_form_board.py --cell 1024 --zoom 2 --suffix hd
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

import make_slot_montage as msm

REPO_ROOT = msm.REPO_ROOT
LABELS_PATH = REPO_ROOT / "tools/recognition_eval/labels/starter_frames_labels.json"
PHASH_INDEX = REPO_ROOT / "assets/data/head_phash_index.json"
OUT_DIR = REPO_ROOT / "temp_references/samples/_form_boards"

FONT_PATH = Path("C:/Windows/Fonts/msyh.ttc")
CELL = 168
LABEL_H = 40
TITLE_H = 46
PAD = 14
BG = (22, 22, 26)
FG = (232, 232, 238)
DIM = (140, 200, 255)
WARN = (255, 170, 90)


def load_font(size: int) -> ImageFont.FreeTypeFont:
    try:
        return ImageFont.truetype(str(FONT_PATH), size)
    except OSError:
        return ImageFont.load_default()


def load_forms() -> dict[str, list[dict]]:
    """petName -> head_big 形态条目（按 assetPath 去重，保持索引顺序）。"""
    idx = json.loads(PHASH_INDEX.read_text(encoding="utf-8"))
    by_pet: dict[str, list[dict]] = {}
    for e in idx["entries"]:
        if "/head_big/" not in e["assetPath"]:
            continue
        bucket = by_pet.setdefault(e["petName"], [])
        if all(x["assetPath"] != e["assetPath"] for x in bucket):
            bucket.append(e)
    return by_pet


def load_occurrences() -> dict[str, list[tuple[str, int, bool]]]:
    """petName -> [(frame_id, slot, 已填 formName 非空)]。"""
    labels = json.loads(LABELS_PATH.read_text(encoding="utf-8"))
    out: dict[str, list[tuple[str, int, bool]]] = {}
    for f in labels["frames"]:
        for s in f.get("myTeam", []):
            out.setdefault(s["petName"], []).append(
                (f["id"], s["slot"], bool(s.get("formName")))
            )
    return out


def crop_slot(source_image: str, regions: dict, slot: int) -> Image.Image:
    with Image.open(msm.SAMPLES_DIR / source_image) as im:
        img = im.convert("RGB")
        box = msm.rect_of(regions[f"left_pet_{slot}_avatar"], *img.size)
        return img.crop(box)


def form_key(entry: dict) -> str:
    return entry["form"] or "(默认)"


def draw_wrapped(draw: ImageDraw.ImageDraw, x: int, y: int, w: int, text: str,
                 font, fill, max_lines: int = 2, line_h: int = 18) -> None:
    """按字符贪心折行居中绘制（CJK 无空格，不能按词折行）。"""
    per = max(1, int(w / (font.size * 0.62)))
    lines = [text[i:i + per] for i in range(0, len(text), per)][:max_lines]
    if len(text) > per * max_lines:
        lines[-1] = lines[-1][: per - 1] + "…"
    for i, line in enumerate(lines):
        tw = draw.textlength(line, font=font)
        draw.text((x + (w - tw) / 2, y + i * line_h), line, font=font, fill=fill)


def build_board(pet: str, occ: list[tuple[str, int, bool]], forms: list[dict],
                frame_index: dict[str, str], cell: int = CELL, zoom: int = 1) -> Image.Image:
    cols = max(len(occ), len(forms), 1)
    width = PAD + cols * (cell + PAD)
    height = TITLE_H + (cell + LABEL_H + PAD) * 2 + PAD
    board = Image.new("RGB", (width, height), BG)
    draw = ImageDraw.Draw(board)
    title_font = load_font(23)
    label_font = load_font(16)

    shared = {}
    for e in forms:
        shared[e["assetPath"]] = shared.get(e["assetPath"], 0) + 1

    def place(im: Image.Image, x: int, y: int) -> None:
        """缩放进 cell（只降不升）后按 zoom 整数倍放大，居中贴到 (x, y) 单元格。"""
        im = im.copy()
        im.thumbnail((cell, cell), Image.LANCZOS)
        if zoom != 1:
            im = im.resize((im.width * zoom, im.height * zoom), Image.LANCZOS)
        board.paste(im, (x + (cell - im.width) // 2, y + (cell - im.height) // 2),
                    im if im.mode == "RGBA" else None)

    draw.text((PAD, PAD), f"{pet}   模板库 {len(forms)} 形态 / 我方出现 {len(occ)} 槽"
                          f"   [cell={cell} zoom={zoom}]",
              font=title_font, fill=FG)

    y = TITLE_H
    draw.text((PAD, y), "槽位（真机截图裁剪，原生分辨率）：", font=label_font, fill=DIM)
    y_img = y + 20
    for i, (fid, slot, filled) in enumerate(occ):
        x = PAD + i * (cell + PAD)
        bucket = msm.snap_bucket(*Image.open(msm.SAMPLES_DIR / frame_index[fid]).size)
        crop = crop_slot(frame_index[fid], msm.load_regions(bucket), slot)
        place(crop, x, y_img)
        tag = f"{fid[-3:]}-S{slot}" + ("（已填）" if filled else "")
        draw_wrapped(draw, x, y_img + cell, cell, tag, label_font, FG)

    y = TITLE_H + cell + LABEL_H + PAD
    draw.text((PAD, y), "形态资产（head_big）：", font=label_font, fill=DIM)
    y_img = y + 20
    for i, e in enumerate(forms):
        x = PAD + i * (cell + PAD)
        with Image.open(REPO_ROOT / e["assetPath"]) as src:
            place(src.convert("RGBA"), x, y_img)
        label = form_key(e) + ("　⚠同图" if shared[e["assetPath"]] > 1 else "")
        draw_wrapped(draw, x, y_img + cell, cell, label, label_font,
                     WARN if shared[e["assetPath"]] > 1 else DIM)

    return board


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pets", default="", help="逗号分隔的精灵名；留空=自动取待判形集合")
    parser.add_argument("--include-filled", action="store_true",
                        help="连同已填 formName 的多形态精灵一并出板")
    parser.add_argument("--cell", type=int, default=CELL,
                        help="单元格边长；默认 168 会降采样，传大值（如 1024）=原生分辨率")
    parser.add_argument("--zoom", type=int, default=1,
                        help="落板后再整数倍放大（LANCZOS），仅便于肉眼观察")
    parser.add_argument("--suffix", default="", help="输出文件名后缀，如 hd -> formboard_x_hd.png")
    args = parser.parse_args()

    if args.zoom < 1:
        raise SystemExit("--zoom 必须 >= 1")

    forms_by_pet = load_forms()
    occ_by_pet = load_occurrences()

    if args.pets.strip():
        targets = [p.strip() for p in args.pets.split(",") if p.strip()]
    else:
        targets = []
        for pet, occ in occ_by_pet.items():
            forms = forms_by_pet.get(pet, [])
            if len(forms) < 2:
                continue
            if not args.include_filled and all(filled for _, _, filled in occ):
                continue
            targets.append(pet)

    if not targets:
        raise SystemExit("没有待判形精灵（可加 --include-filled 或 --pets 指定）")

    frame_index = {f["id"]: f["sourceImage"]
                   for f in json.loads(LABELS_PATH.read_text(encoding="utf-8"))["frames"]}

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for pet in targets:
        board = build_board(pet, occ_by_pet[pet], forms_by_pet.get(pet, []), frame_index,
                            cell=args.cell, zoom=args.zoom)
        stem = f"formboard_{pet}" + (f"_{args.suffix}" if args.suffix else "")
        out_path = OUT_DIR / f"{stem}.png"
        board.save(out_path)
        print(f"{pet} -> {out_path} ({board.width}x{board.height}, "
              f"{len(forms_by_pet.get(pet, []))} 形态)")


if __name__ == "__main__":
    main()
