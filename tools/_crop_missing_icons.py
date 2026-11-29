"""临时脚本：从 _contact_sheet.png 切出指定位置的图标。

contact_sheet 网格结构（来自 cut_buff_icons.py）：
- cols = 12（每行 12 个图标）
- cell_size = 96（图标尺寸）
- label_height = 18（标签高度）
- 总尺寸：1152 × 2394

r{R}_c{C} 对应 idx = R * 12 + C（切割顺序索引）
"""
import sys
from pathlib import Path

CONTACT_SHEET = Path(__file__).resolve().parent.parent / 'temp_references' / 'icon_identification' / '_contact_sheet.png'
OUT_DIR = Path(__file__).resolve().parent.parent / 'temp_references' / 'icon_identification'

COLS = 12
CELL_SIZE = 96
LABEL_HEIGHT = 18
# 每行高度 = cell_size + label_height = 114


def crop_position(sheet, r: int, c: int):
    """从 contact_sheet 切出 r{R}_c{C} 位置的图标。

    Returns:
        (图标 crop, label crop) 或 (None, None) 如果越界
    """
    from PIL import Image
    width, height = sheet.size
    # 总行数
    total_rows = (247 + COLS - 1) // COLS  # 21 行
    if r >= total_rows or c >= COLS:
        return None, None
    # 计算位置
    px = c * CELL_SIZE
    py = r * (CELL_SIZE + LABEL_HEIGHT)
    # 图标区域
    icon_crop = sheet.crop((px, py, px + CELL_SIZE, py + CELL_SIZE))
    # label 区域
    label_crop = sheet.crop((px, py + CELL_SIZE, px + CELL_SIZE, py + CELL_SIZE + LABEL_HEIGHT))
    return icon_crop, label_crop


def has_content(img) -> bool:
    """检查图像是否有非背景内容（背景是灰色 128,128,128）。"""
    if img.mode != 'RGBA':
        img = img.convert('RGBA')
    pixels = list(img.getdata())
    # 背景色是 (128, 128, 128, 255)
    non_bg = sum(1 for p in pixels if abs(p[0] - 128) > 20 or abs(p[1] - 128) > 20 or abs(p[2] - 128) > 20 or p[3] < 200)
    return non_bg > 50  # 至少 50 个像素非背景


def main():
    try:
        from PIL import Image
    except ImportError:
        print('[ERROR] PIL 未安装')
        return

    sheet = Image.open(CONTACT_SHEET)
    print(f'_contact_sheet.png: {sheet.size}')

    positions = ['r20_c2', 'r18_c10', 'r10_c9']
    for pos in positions:
        parts = pos.split('_')
        r = int(parts[0][1:])
        c = int(parts[1][1:])
        idx = r * COLS + c
        print(f'\n=== {pos} (idx={idx}) ===')

        icon, label = crop_position(sheet, r, c)
        if icon is None:
            print(f'  越界')
            continue

        has_icon = has_content(icon)
        print(f'  图标区域有内容: {has_icon}')

        if has_icon:
            out = OUT_DIR / f'_missing_{pos}.png'
            icon.save(out)
            print(f'  ✓ 已保存: {out.name}')

        # 也保存 label
        label_out = OUT_DIR / f'_missing_{pos}_label.png'
        label.save(label_out)
        print(f'  label 已保存: {label_out.name}')

    # 同时列出 raw 目录中实际存在的所有 r20/r18 行文件
    print('\n=== raw 目录中 r20 行文件 ===')
    for f in sorted(OUT_DIR.glob('_grid_r20_*.png')):
        print(f'  {f.name}')

    print('\n=== raw 目录中 r18 行文件 ===')
    for f in sorted(OUT_DIR.glob('_grid_r18_*.png')):
        print(f'  {f.name}')


if __name__ == '__main__':
    main()
