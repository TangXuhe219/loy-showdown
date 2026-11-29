"""首发帧槽位拼图工具（读图标定辅助）。

用途
----
把 tools/recognition_eval/samples/starter_frames/ 下的真机整帧截图，
按帧分辨率吸附最近的 assets/config/regions_mobile_*.json 标定桶（复刻 snapFamily），
再按该桶的区域 ratio 裁出「12 槽头像 + 12 槽名称」，放大后拼成便于肉眼读图的对照图，
用于产出 tools/recognition_eval/labels/starter_frames_labels.json 的真值草稿。
当前样本含 2670x1200（2_33 桶）与 2340x1080（2_17 桶）两种分辨率。

拼图布局（每帧 1 张）：6 行 x 6 列
    行 = 槽位序号 1..6
    列 = [左头像 | 左名称 | 左标记 | 右头像 | 右名称 | 右标记]

口径
----
- 裁剪坐标与 Android RegionConfigLoader.toCalibRect 一致：left/top/right/bottom 各自
  按 ratio * 边长 后直接取整（截断），不使用四舍五入。
- 左 = 我方（left_pet_*），右 = 敌方（right_pet_*）。
- 仅读样本与标定文件，输出写到 temp_references/samples/_slot_montage/（该目录被 .gitignore 排除），
  不产出任何进版本库的中间物。

用法
----
    python tools/recognition_eval/make_slot_montage.py [--frames 001,012] [--scale 2]
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parents[2]
# 标定桶族：按帧长边/短边比吸附最近桶（复刻 Android RegionConfigLoader.snapFamily）。
# 2026-09-12 扩展：本批样本含 2670x1200 与 2340x1080 两种分辨率，原实现只认前者。
REGION_BUCKETS = [
    (REPO_ROOT / "assets/config/regions_mobile_2_33(2670x1200).json", 2670.0 / 1200.0),
    (REPO_ROOT / "assets/config/regions_mobile_2_17(2340x1080).json", 2340.0 / 1080.0),
]
SAMPLES_DIR = REPO_ROOT / "tools/recognition_eval/samples/starter_frames"
OUT_DIR = REPO_ROOT / "temp_references/samples/_slot_montage"

SLOT_COUNT = 6
AVATAR_SCALE = 4
NAME_SCALE = 3
# 标记（问号）区原始裁剪仅 ~30px，需放大才可读；但不按固定倍数放大：某些标定桶的
# 标记区比例明显异常（如 regions_mobile_2_17 右侧标记高达 0.3 宽），按倍数放大会把画布
# 撑到 1.9 万像素。故统一按目标高度等比缩放，保证渲染尺寸有界。
MARK_TARGET_H = 96
MARK_MAX_W = 160
GUTTER = 12
LABEL_W = 44


def load_regions(path: Path) -> dict:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)["regions"]


def snap_bucket(width: int, height: int) -> Path:
    """按帧长边/短边比吸附最近标定桶（复刻 snapFamily 的「绝对差最小」语义）。"""
    ratio = max(width, height) / min(width, height)
    return min(REGION_BUCKETS, key=lambda b: abs(b[1] - ratio))[0]


def fit_height(crop: Image.Image, target_h: int, max_w: int) -> Image.Image:
    """等比缩放到目标高度；若宽度超上限则以宽度为准，保证渲染尺寸有界。"""
    scale = target_h / crop.height
    if crop.width * scale > max_w:
        scale = max_w / crop.width
    return crop.resize(
        (max(1, int(crop.width * scale)), max(1, int(crop.height * scale))), Image.LANCZOS
    )


def warn_suspect_marks(regions: dict) -> None:
    """标记区比例明显偏大（合法问号区宽/高应 ≤ ~0.05）时告警，提示标定可能出错。"""
    for side in ("left", "right"):
        for n in range(1, SLOT_COUNT + 1):
            g = regions.get(f"random_mark_{side}_{n}")
            if g and (g["width_ratio"] > 0.05 or g["height_ratio"] > 0.05):
                print(
                    f"  [警告] random_mark_{side}_{n} 标定比例异常 "
                    f"({g['width_ratio']:.4f}x{g['height_ratio']:.4f})，裁剪内容可能不是问号"
                )



def rect_of(region: dict, width: int, height: int) -> tuple[int, int, int, int]:
    """复刻 toCalibRect 的截断语义（rotation != 0 的区域本场景不存在，不做 AABB 展开）。"""
    left = region["left_ratio"] * width
    top = region["top_ratio"] * height
    right = left + region["width_ratio"] * width
    bottom = top + region["height_ratio"] * height
    return (int(left), int(top), int(right), int(bottom))


def build_frame_sheet(regions: dict, path: Path) -> Image.Image:
    with Image.open(path) as src:
        img = src.convert("RGB")
        width, height = img.size

        avatar_cells: list[tuple[str, Image.Image]] = []
        name_cells: list[tuple[str, Image.Image]] = []
        mark_cells: list[tuple[str, Image.Image]] = []
        for side in ("left", "right"):
            tag = "L" if side == "left" else "R"
            for n in range(1, SLOT_COUNT + 1):
                for key, bucket, scale in (
                    (f"{side}_pet_{n}_avatar", avatar_cells, AVATAR_SCALE),
                    (f"{side}_pet_{n}_name", name_cells, NAME_SCALE),
                    (f"random_mark_{side}_{n}", mark_cells, None),
                ):
                    if key not in regions:
                        raise SystemExit(f"标定文件缺区域: {key}")
                    crop = img.crop(rect_of(regions[key], width, height))
                    if scale is None:
                        crop = fit_height(crop, MARK_TARGET_H, MARK_MAX_W)
                    else:
                        crop = crop.resize(
                            (crop.width * scale, crop.height * scale), Image.LANCZOS
                        )
                    bucket.append((f"{tag}{n}", crop))

    avatar_h = max(c.height for _, c in avatar_cells)
    name_h = max(c.height for _, c in name_cells)
    mark_h = max(c.height for _, c in mark_cells)
    avatar_w = max(c.width for _, c in avatar_cells)
    name_w = max(c.width for _, c in name_cells)
    mark_w = max(c.width for _, c in mark_cells)
    row_h = max(avatar_h, name_h, mark_h) + 2 * GUTTER
    row_w = LABEL_W + GUTTER + 2 * (avatar_w + name_w + mark_w + 3 * GUTTER)
    sheet = Image.new("RGB", (row_w, row_h * SLOT_COUNT), (24, 24, 28))
    draw = ImageDraw.Draw(sheet)

    for row in range(SLOT_COUNT):
        y = row * row_h + GUTTER
        draw.text((6, y + avatar_h // 2), f"{row + 1}", fill=(255, 220, 120))
        x = LABEL_W + GUTTER
        for col, bucket in enumerate(
            (
                avatar_cells[row],
                name_cells[row],
                mark_cells[row],
                avatar_cells[SLOT_COUNT + row],
                name_cells[SLOT_COUNT + row],
                mark_cells[SLOT_COUNT + row],
            )
        ):
            label, cell = bucket
            draw.text((x, y - 10), label, fill=(150, 210, 255))
            sheet.paste(cell, (x, y))
            x += cell.width + GUTTER

    return sheet


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--frames", default="", help="逗号分隔的帧号，如 001,012；留空=全部")
    parser.add_argument("--scale", type=float, default=1.0, help="整体缩放系数（默认 1.0）")
    args = parser.parse_args()

    if args.frames.strip():
        wanted = [f"starter_landscape_{s.strip()}.jpg" for s in args.frames.split(",") if s.strip()]
    else:
        wanted = sorted(p.name for p in SAMPLES_DIR.glob("starter_landscape_*.jpg"))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    checked_buckets: set[Path] = set()
    for name in wanted:
        src_path = SAMPLES_DIR / name
        if not src_path.exists():
            raise SystemExit(f"样本缺失: {src_path}")
        with Image.open(src_path) as probe:
            width, height = probe.size
        bucket = snap_bucket(width, height)
        regions = load_regions(bucket)
        if bucket not in checked_buckets:
            checked_buckets.add(bucket)
            warn_suspect_marks(regions)
        sheet = build_frame_sheet(regions, src_path)
        if args.scale != 1.0:
            sheet = sheet.resize(
                (int(sheet.width * args.scale), int(sheet.height * args.scale)), Image.LANCZOS
            )
        out_path = OUT_DIR / f"{src_path.stem}_slots.png"
        sheet.save(out_path)
        print(f"{name} -> {out_path} ({sheet.width}x{sheet.height})")


if __name__ == "__main__":
    main()
