"""临时脚本：对比 r2_c4 和 r10_c9 两个图标是否相同/相似。

用于判断"中毒印记 r10_c9"是新图标还是 r2_c4 的误识别。
同时分析 _contact_sheet.png 上 r20_c2 和 r18_c10 位置是否有图标。
"""
import sys
from pathlib import Path

RAW_DIR = Path(__file__).resolve().parent.parent / 'temp_references' / 'icon_identification' / 'raw'
CONTACT_SHEET = Path(__file__).resolve().parent.parent / 'temp_references' / 'icon_identification' / '_contact_sheet.png'


def image_hash(path: Path) -> str:
    """计算图像感知哈希（简化版：缩放为 8x8 灰度 + 阈值化）。

    用于快速判断两图是否相似。
    """
    try:
        from PIL import Image
    except ImportError:
        return 'PIL_NOT_INSTALLED'

    img = Image.open(path).convert('L').resize((8, 8))
    pixels = list(img.getdata())
    avg = sum(pixels) / len(pixels)
    bits = ''.join('1' if p > avg else '0' for p in pixels)
    # 转为十六进制
    return hex(int(bits, 2))[2:].zfill(16)


def hamming_distance(h1: str, h2: str) -> int:
    """计算两个哈希的汉明距离。"""
    if len(h1) != len(h2):
        return 64
    n1 = int(h1, 16)
    n2 = int(h2, 16)
    return bin(n1 ^ n2).count('1')


def main():
    # 1. 对比 r2_c4 vs r10_c9
    r2_c4 = RAW_DIR / '_grid_r2_c4.png'
    r10_c9 = RAW_DIR / '_grid_r10_c9.png'

    print('=== 对比 r2_c4 (当前 mark_poison) vs r10_c9 (新识别中毒印记) ===')
    if r2_c4.exists() and r10_c9.exists():
        h1 = image_hash(r2_c4)
        h2 = image_hash(r10_c9)
        dist = hamming_distance(h1, h2)
        print(f'  r2_c4  哈希: {h1}  大小: {r2_c4.stat().st_size} B')
        print(f'  r10_c9 哈希: {h2}  大小: {r10_c9.stat().st_size} B')
        print(f'  汉明距离: {dist} / 64')
        if dist == 0:
            print('  → 两图完全相同（可能是同一图标的两个副本）')
        elif dist < 5:
            print('  → 两图非常相似（可能是同一图标的不同切分）')
        elif dist < 15:
            print('  → 两图相似但有差异（可能是同一概念的不同图标版本）')
        else:
            print('  → 两图差异显著（很可能是不同的图标）')
    else:
        missing = []
        if not r2_c4.exists():
            missing.append('r2_c4')
        if not r10_c9.exists():
            missing.append('r10_c9')
        print(f'  缺失文件: {missing}')

    # 2. 分析 _contact_sheet.png 的 r20_c2 / r18_c10 位置
    print('\n=== 分析 _contact_sheet.png 上 r20_c2 / r18_c10 位置 ===')
    if not CONTACT_SHEET.exists():
        print(f'  [ERROR] _contact_sheet.png 不存在')
        return

    try:
        from PIL import Image
    except ImportError:
        print('  [ERROR] PIL 未安装')
        return

    img = Image.open(CONTACT_SHEET)
    width, height = img.size
    print(f'  _contact_sheet.png 尺寸: {width}x{height}')

    # 假设 contact_sheet 是 21 列 × 21 行的网格
    # 计算每个 cell 的尺寸
    cell_w = width // 21
    cell_h = height // 21
    print(f'  推测每 cell 尺寸: {cell_w}x{cell_h} (21列x21行网格)')

    for pos in ['r20_c2', 'r18_c10']:
        parts = pos.split('_')
        r = int(parts[0][1:])
        c = int(parts[1][1:])
        # 计算 crop 区域
        left = c * cell_w
        upper = r * cell_h
        right = left + cell_w
        lower = upper + cell_h
        crop = img.crop((left, upper, right, lower))
        # 检查是否有内容（非全透明/非全白）
        if crop.mode != 'RGBA':
            crop = crop.convert('RGBA')
        pixels = list(crop.getdata())
        # 统计非透明像素数
        non_transparent = sum(1 for p in pixels if p[3] > 30)
        total = len(pixels)
        ratio = non_transparent / total if total > 0 else 0
        print(f'  {pos} (row={r}, col={c}): 非透明像素 {non_transparent}/{total} ({ratio:.2%})')
        if ratio < 0.01:
            print(f'    → 几乎空白（无图标）')
        elif ratio < 0.05:
            print(f'    → 内容很少（可能是边缘/光晕）')
        else:
            print(f'    → 有图标内容（应该被切分但漏了）')
            # 保存 crop 供用户查看
            out = Path(__file__).resolve().parent.parent / 'temp_references' / 'icon_identification' / f'_missing_{pos}.png'
            crop.save(out)
            print(f'    → 已保存: {out.name}')


if __name__ == '__main__':
    main()
