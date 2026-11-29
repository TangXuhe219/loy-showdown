"""生成技能/特性图标对照图。

用法：
    python tools/generate_icon_contact_sheet.py assets/icons/skills
    python tools/generate_icon_contact_sheet.py assets/images/icons/traits --columns 8 --size 96
"""
import argparse
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def generate_contact_sheet(
    icons: list[tuple[str, Image.Image]],
    output_path: Path,
    columns: int = 10,
    cell_size: tuple[int, int] = (64, 64),
    bg_color: tuple[int, int, int, int] = (255, 255, 255, 255),
    label_color: tuple[int, int, int, int] = (0, 0, 0, 255),
    margin: int = 8,
    label_h: int = 14,
) -> None:
    """生成图标对照图，便于快速目视检查去背景/切割效果。

    Args:
        icons: (标签, 图像) 列表。
        output_path: 输出 PNG 路径。
        columns: 每行图标数。
        cell_size: 单个单元格尺寸 (宽, 高)。
        bg_color: 画布背景色（RGBA）。白色背景可暴露透明区域。
        label_color: 标签文字颜色。
        margin: 单元格间距。
        label_h: 标签行高度。
    """
    if not icons:
        print('[WARN] 无图标可生成对照图')
        return

    rows = math.ceil(len(icons) / columns)
    thumb_w, thumb_h = cell_size

    canvas_w = columns * (thumb_w + margin) + margin
    canvas_h = rows * (thumb_h + label_h + margin) + margin
    canvas = Image.new('RGBA', (canvas_w, canvas_h), bg_color)

    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype('arial.ttf', 11)
    except Exception:
        font = ImageFont.load_default()

    for idx, (label, img) in enumerate(icons):
        row = idx // columns
        col = idx % columns
        x = margin + col * (thumb_w + margin)
        y = margin + row * (thumb_h + label_h + margin)

        # 复制原图避免修改输入
        thumb = img.copy()
        thumb.thumbnail((thumb_w, thumb_h), Image.LANCZOS)
        paste_x = x + (thumb_w - thumb.width) // 2
        paste_y = y + (thumb_h - thumb.height) // 2
        canvas.paste(thumb, (paste_x, paste_y), thumb)

        # 标签截断避免重叠
        max_label_w = thumb_w + margin
        label_text = label
        bbox = draw.textbbox((0, 0), label_text, font=font)
        while bbox[2] - bbox[0] > max_label_w and len(label_text) > 3:
            label_text = label_text[:-1]
            bbox = draw.textbbox((0, 0), label_text + '…', font=font)
        if bbox[2] - bbox[0] > max_label_w:
            label_text = label_text[:3] + '…'
        else:
            label_text = label_text + ('…' if label_text != label else '')

        draw.text((x, y + thumb_h), label_text, fill=label_color, font=font)

    canvas.save(output_path, 'PNG')
    print(f'[INFO] 对照图已保存: {output_path} ({canvas_w}x{canvas_h}, {len(icons)} 个图标)')


def main():
    parser = argparse.ArgumentParser(description='生成图标对照图')
    parser.add_argument('dir', type=str, help='图标目录（相对项目根路径或绝对路径）')
    parser.add_argument('--columns', type=int, default=10, help='每行图标数（默认 10）')
    parser.add_argument('--size', type=int, default=64, help='单元格边长（默认 64）')
    parser.add_argument('--output', type=str, help='输出文件名（默认 _<dir_name>_contact.png）')
    args = parser.parse_args()

    project_root = Path(__file__).resolve().parent.parent
    dir_path = Path(args.dir)
    if not dir_path.is_absolute():
        dir_path = project_root / dir_path

    if not dir_path.exists():
        print(f'[ERROR] 目录不存在: {dir_path}')
        return

    icons = []
    for p in sorted(dir_path.iterdir()):
        if p.is_dir():
            continue
        if p.suffix.lower() not in ('.png', '.webp'):
            continue
        if '_bak' in p.stem:
            continue
        try:
            img = Image.open(p).convert('RGBA')
            icons.append((p.stem, img))
        except Exception as e:
            print(f'[WARN] 无法打开 {p}: {e}')

    if args.output:
        output_path = Path(args.output)
        if not output_path.is_absolute():
            output_path = project_root / 'temp_references' / 'icon_identification' / output_path
    else:
        output_path = project_root / 'temp_references' / 'icon_identification' / f'_{dir_path.name}_contact.png'

    output_path.parent.mkdir(parents=True, exist_ok=True)
    generate_contact_sheet(
        icons,
        output_path,
        columns=args.columns,
        cell_size=(args.size, args.size),
    )


if __name__ == '__main__':
    main()
