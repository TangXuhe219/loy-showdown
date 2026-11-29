# -*- coding: utf-8 -*-
"""产出合作方交付版：images/（训练图）+ mapping/（映射与审计）+ eval_realframes/（实战验证集）。

验证集与训练图彻底分开：eval_realframes/ 内是 20 帧实机对局截图按 App 同款标定框
裁剪的 160 个槽位头像 + truth.csv 人工确认真值，模型训练素材中不含这些裁剪图（held-out）。

输入：exports/ml_avatar_pack_v2_1/（webp 原样复制，不转格式）
产出：exports/ml_pack_partner_v2_1/ → zip
"""
import csv
import json
import re
import shutil
import sys
from pathlib import Path

from PIL import Image

REPO = Path(__file__).resolve().parents[2]
SRC_PACK = REPO / "exports/ml_avatar_pack_v2_1"
OUT = REPO / "exports/ml_pack_partner_v2_1"
FRAMES_DIR = REPO / "tools/recognition_eval/samples/starter_frames"
LABELS_JSON = REPO / "tools/recognition_eval/labels/starter_frames_labels.json"
REGIONS_JSON = REPO / "assets/config/regions_mobile_2_33(2670x1200).json"
SAFE_ID = re.compile(r"^[A-Za-z0-9_]+$")


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    img_dir = OUT / "images"
    map_dir = OUT / "mapping"
    ev_dir = OUT / "eval_realframes" / "images"
    for d in (img_dir, map_dir, ev_dir):
        d.mkdir(parents=True)

    # 1) images/ —— 训练图 webp 原样（glob 枚举建索引后按名复制，不拼路径）
    src_index = {p.name: p for p in (SRC_PACK / "images").glob("*.webp")}
    for name, src in sorted(src_index.items()):
        shutil.copy2(src, img_dir / name)
    n_img = len(src_index)

    # 2) mapping/ —— manifest + 审计
    manifest = list(csv.DictReader(open(SRC_PACK / "manifest.csv", encoding="utf-8-sig")))
    shutil.copy2(SRC_PACK / "manifest.csv", map_dir / "manifest.csv")
    shutil.copy2(SRC_PACK / "manifest.json", map_dir / "manifest.json")
    shutil.copy2(SRC_PACK / "summary.json", map_dir / "summary.json")
    for f in (SRC_PACK / "audit").glob("*.csv"):
        shutil.copy2(f, map_dir / f.name)

    # 3) eval_realframes/ —— 实战验证集（与评估脚本同款裁剪框；帧按索引查表）
    regions = json.loads(REGIONS_JSON.read_text(encoding="utf-8"))["regions"]
    frames = json.loads(LABELS_JSON.read_text(encoding="utf-8"))["frames"]
    frame_index = {p.name: p for p in FRAMES_DIR.glob("*.jpg")}
    truth_rows = []
    for fr in frames:
        src_frame = frame_index.get(fr["sourceImage"])
        if src_frame is None or not SAFE_ID.match(fr["id"]):
            raise ValueError(f"bad frame: {fr['id']}")
        with Image.open(src_frame) as im:
            w, h = im.size
            for side, team in (("left", fr["myTeam"]), ("right", fr["enemyTeam"])):
                for m in team:
                    r = regions[f"{side}_pet_{m['slot']}_avatar"]
                    l, t = round(r["left_ratio"] * w), round(r["top_ratio"] * h)
                    box = (l, t, l + round(r["width_ratio"] * w), t + round(r["height_ratio"] * h))
                    fname = f"{fr['id']}_{side[0].upper()}{m['slot']:02d}.jpg"
                    crop = im.crop(box).convert("RGB")
                    crop.save(ev_dir / fname, "JPEG", quality=95)
                    truth_rows.append({"file": "images/" + fname, "frame": fr["id"],
                                       "side": "my" if side == "left" else "enemy",
                                       "slot": m["slot"], "pet_name": m["petName"],
                                       "form_name": m.get("formName") or ""})
    with open(OUT / "eval_realframes" / "truth.csv", "w", newline="", encoding="utf-8-sig") as fp:
        w = csv.DictWriter(fp, fieldnames=["file", "frame", "side", "slot", "pet_name", "form_name"])
        w.writeheader()
        w.writerows(truth_rows)

    # 4) 顶层 README
    (OUT / "README.md").write_text(f"""# 头像分类合作包 v2.1（训练 + 实战验证）

## 结构
- `images/`：{n_img} 张训练图（webp 原样）= 621 form 全覆盖 + 18 人工裁定补充样本 + 169 异色。
  命名 `{{form_id}}.webp` / `{{form_id}}__shiny.webp` / `{{form_id}}_b.webp`（同 form 补充样本，同类）。
- `mapping/`：`manifest.csv`（每图 ↔ form_id / game_base_conf_id / 中文名 / 形态名 / shiny /
  content_hash 像素哈希）+ `manifest.json` + 审计表（假异色剔除 / 跨 form 同图清单 / 异色声明差异）。
- `eval_realframes/`：**实战验证集，与训练图完全分开**（held-out——训练素材不含任何实机裁剪图）。
  `images/` 为 20 帧实机对局截图按 App 同款标定框裁剪的 160 个槽位头像，
  `truth.csv` 为人工确认真值（含玩家昵称已修正后的真身名）。
  **我方基准：top1 85.0% / top5 91.9%**（口径：top5 内命中 pet_name 且形态名一致或真值形态为空）。

## 类别口径
- 类别 = form（621 类）+ shiny 二分类头；一个 form 的多张图同类。
- 异色 = 同一 form 的皮肤（不改形态身份），勿作独立大类。
- `dedup_group` 非空的图 = 多形态共用同一张图（游戏本体如此），按同图合并类别。
- 异色图含 52 张 Bwiki 128px 补充（manifest `source_tier=bwiki_shiny`，低清口径已登记）。
""", encoding="utf-8")

    import zipfile
    zp = OUT.with_name(OUT.name + ".zip")
    with zipfile.ZipFile(zp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for p in sorted(OUT.rglob("*")):
            if p.is_file():
                z.write(p, p.relative_to(OUT.parent).as_posix())
    print(f"images={n_img} eval_crops={len(truth_rows)} zip -> {zp} ({zp.stat().st_size/1e6:.1f} MB)")


if __name__ == "__main__":
    sys.exit(main())
