#!/usr/bin/env python3
"""从 UE PaperSprite 图集里切出单张精灵 PNG（HUD 贴图用）。

背景：游戏的 HUD 贴图都在 `.../BattleUI/Raw/Atlas/<组>/` 下，目录里**只有 Frame 的 json**
（PaperSprite 导出），真正的像素在 `<组>/Textures/<组>.png` 一张大图里。本脚本按 json 的
`BakedSourceUV` / `BakedSourceDimension` 把大图裁成单张 PNG，并给出 9-slice 建议内缩。

用法（路径全部用参数给，脚本内不写死机器路径）：

    python tools/hud/export_atlas_sprites.py \
        --sheet  D:/pak_unpack_test/parsed_hud/.../Atlas/Combat/Textures/Combat.png \
        --frames D:/pak_unpack_test/parsed_hud/.../Atlas/Combat/Frames \
        --out    android/app/src/main/assets/hud \
        --names  img_qiu,img_tiao,img_hpbaise,jineng_di,Select_jineng

只读源资产：不写回 pak、不改 json（L1-019 同理：产物与来源一一对应，可重跑）。

✅ L1-016（切图公式单点，Python 与渲染两侧只有一份）、L2-012（产物进 assets，源资产不入库）
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from PIL import Image

# ── sprite 名 ↔ frame json 文件名 ────────────────────────────────────────────
# 导出器把 PaperSprite 命名为 `img_qiu_png`（贴图名末尾带 `_png`），文件名即 `<name>_png.json`。


def load_sprite_rect(frames_dir: Path, name: str) -> tuple[int, int, int, int] | None:
    """读 `<name>_png.json` 的 UV/尺寸，返回 (x, y, w, h)（像素，左上原点）。"""
    path = frames_dir / f"{name}_png.json"
    if not path.exists():
        return None
    data = json.loads(path.read_text(encoding="utf-8"))
    for obj in data:
        props = obj.get("Properties") or {}
        if "BakedSourceUV" not in props:
            continue
        uv = props["BakedSourceUV"]
        dim = props.get("BakedSourceDimension") or props.get("SourceDimension") or {}
        return (
            int(round(float(uv.get("X", 0)))),
            int(round(float(uv.get("Y", 0)))),
            int(round(float(dim.get("X", 0)))),
            int(round(float(dim.get("Y", 0)))),
        )
    return None


def alpha_bbox(im: Image.Image) -> tuple[int, int, int, int] | None:
    return im.getchannel("A").getbbox() if im.mode == "RGBA" else None


def crop_sprite(sheet: Image.Image, rect: tuple[int, int, int, int], flip_y: bool) -> Image.Image:
    x, y, w, h = rect
    top = sheet.height - (y + h) if flip_y else y
    return sheet.crop((x, top, x + w, top + h))


def pick_orientation(sheet: Image.Image, rect: tuple[int, int, int, int]) -> tuple[Image.Image, bool]:
    """**默认不翻转**：Paper2D 的 `BakedSourceUV` 是「纹理源空间的左上角」，与 PNG 同向。

    2026-11-10 在 `Combat` 图集上实测确认（flipY 会切到邻块，得到纯色方块/杂色斜块）：
    `img_qiu`（球）、`img_hpbaise`（白条）、`jineng_di`（技能底）在 noFlip 下才成形。
    保留 `--flip-y` 开关只为兼容其它导出器，**不再自动猜**（猜错会静默产出错图，比缺图更坏）。
    """
    return crop_sprite(sheet, rect, False), False


def slice_insets(im: Image.Image) -> dict[str, int]:
    """由 alpha 边沿估 9-slice 内缩（源图像素）：圆角矩形的「透明角」宽度就是角半径。

    口径：沿上边从左往右找第一个不透明像素 = `left`；其余三边同理。
    - 圆角矩形 ⇒ 四个内缩 > 0，中间有可拉伸区（可做 9-slice）；
    - 纯矩形/圆形 ⇒ 内缩退化（0 或 = 半宽），调用方按「整图缩放」处理（manifest 里 `nine_slice=false`）。
    """
    a = im.getchannel("A").load()
    w, h = im.size
    left = next((x for x in range(w) if a[x, 0] > 0), 0)
    right = next((x for x in range(w) if a[w - 1 - x, 0] > 0), 0)
    top = next((y for y in range(h) if a[0, y] > 0), 0)
    bottom = next((y for y in range(h) if a[0, h - 1 - y] > 0), 0)
    return {"left": left, "top": top, "right": right, "bottom": bottom}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="从 UE PaperSprite 图集切单张精灵 PNG")
    ap.add_argument("--sheet", required=True, help="图集大图 PNG（<组>/Textures/<组>.png）")
    ap.add_argument("--frames", required=True, help="Frame json 目录（<组>/Frames/）")
    ap.add_argument("--out", required=True, help="输出目录（如 android/app/src/main/assets/hud）")
    ap.add_argument("--names", required=True, help="逗号分隔的 sprite 名（不带 _png 后缀）")
    ap.add_argument("--flip-y", action="store_true", help="按 UE 左下原点翻转 Y（默认不翻转，见 pick_orientation）")
    ap.add_argument("--dry-run", action="store_true", help="只打印不落盘")
    args = ap.parse_args(argv)

    sheet_path = Path(args.sheet)
    frames_dir = Path(args.frames)
    out_dir = Path(args.out)
    if not sheet_path.is_file():
        print(f"图集不存在: {sheet_path}", file=sys.stderr)
        return 2

    sheet = Image.open(sheet_path).convert("RGBA")
    manifest: dict[str, dict] = {}
    missing: list[str] = []

    for name in [n.strip() for n in args.names.split(",") if n.strip()]:
        rect = load_sprite_rect(frames_dir, name)
        if rect is None:
            missing.append(name)
            continue
        im, flip = pick_orientation(sheet, rect)
        if args.flip_y:
            im, flip = crop_sprite(sheet, rect, True), True
        box = alpha_bbox(im)
        insets = slice_insets(im)
        w, h = im.size
        # 四边检测值常不对称（贴图边缘半透明/被邻块切），9-slice 取**对称最大值**并压到 min/3：
        # 圆角贴图的实际半径 ≈ 四个检测值的上界，取 max 才不会把角切掉；上限防止整图退化成角。
        uniform = min(max(insets.values()), min(w, h) // 3)
        nine = uniform >= 2 and uniform * 2 < min(w, h)
        entry = {
            "source": sheet_path.name,
            "uv": list(rect),
            "flip_y": flip,
            "size": list(im.size),
            "alpha_bbox": list(box) if box else None,
            "slice_inset": insets,
            "slice_uniform": uniform,
            "nine_slice": nine,
        }
        manifest[name] = entry
        print(f"{name}: uv={rect} size={im.size} bbox={box} insets={insets} nine_slice={nine}")
        if not args.dry_run:
            out_dir.mkdir(parents=True, exist_ok=True)
            im.save(out_dir / f"{name}.png")

    if missing:
        print(f"缺 frame json: {', '.join(missing)}", file=sys.stderr)
    if not args.dry_run and manifest:
        out_dir.mkdir(parents=True, exist_ok=True)
        # newline="\n"：Windows 上别把清单写成 CRLF（git 会报「工作区 CRLF→LF」并制造整文件 diff）
        (out_dir / "hud_sprites.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        print(f"写入 {out_dir}（{len(manifest)} 张 + hud_sprites.json）")
    return 1 if missing else 0


if __name__ == "__main__":
    raise SystemExit(main())
