"""血脉图标裁剪脚本（连通组件检测版）。

从 XueMai1.png 血脉图标集精确切割 25 个独立血脉图标。
由于图集行高不是均匀分布（7 行但总高 512，非整数行高），
旧版固定网格切割会导致位置偏移；新版改用连通组件检测精确定位每个图标。

输入：temp_references/github_references/pak-public-kit/output/assets/webp/Game/NewRoco/Modules/System/Common/Icon/BuffIcon/Textures/XueMai1.png
输出：assets/icons/bloodline/ 下 25 个 PNG 文件
      assets/seed_data/bloodline_phash.json（pHash 特征库）

血脉布局（按图像实际位置从上到下）：
r1: 草c0, 虫c1, 电c2, 毒c3
r2: 光c0, 幻c1, 火c2, 恶c3
r3: 普c0, 奇异c1, 机械c2, 龙c3
r4: Bossc0, 地c1, 水c2, 萌c3
r5: 首领c0, 污染c1, 武c2, 幽c3
r6: 地c0, 冰c1, 其他1c2, 其他2c3
r7: 翼c0

注意：
- Boss 与首领是完全不同的概念。
- 首领 → leader 类型
- Boss → boss 类型
"""

import json
import math
import os
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

# ── 路径配置 ──
PROJECT_ROOT = Path(__file__).resolve().parent.parent
INPUT_IMAGE = (
    PROJECT_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
    / 'assets'
    / 'webp'
    / 'Game'
    / 'NewRoco'
    / 'Modules'
    / 'System'
    / 'Common'
    / 'Icon'
    / 'BuffIcon'
    / 'Textures'
    / 'XueMai1.png'
)
OUTPUT_DIR = PROJECT_ROOT / 'assets' / 'icons' / 'bloodline'
PHASH_OUTPUT = PROJECT_ROOT / 'assets' / 'seed_data' / 'bloodline_phash.json'

# 连通组件检测参数
ALPHA_THRESHOLD = 30
MIN_PIXELS = 50

def generate_contact_sheet(
    icons: list[tuple[str, Image.Image]],
    output_path: Path,
    columns: int = 5,
    cell_size: tuple[int, int] = (80, 80),
) -> None:
    """生成血脉图标对照图，便于快速目视检查切割效果。"""
    rows = math.ceil(len(icons) / columns)
    thumb_w, thumb_h = cell_size
    margin = 10
    label_h = 20

    canvas_w = columns * (thumb_w + margin) + margin
    canvas_h = rows * (thumb_h + label_h + margin) + margin
    canvas = Image.new('RGBA', (canvas_w, canvas_h), (255, 255, 255, 255))

    try:
        from PIL import ImageDraw, ImageFont
        draw = ImageDraw.Draw(canvas)
        try:
            font = ImageFont.truetype('arial.ttf', 14)
        except Exception:
            font = ImageFont.load_default()
    except Exception:
        draw = None
        font = None

    for idx, (label, img) in enumerate(icons):
        row = idx // columns
        col = idx % columns
        x = margin + col * (thumb_w + margin)
        y = margin + row * (thumb_h + label_h + margin)

        # 缩放到缩略图大小并保持比例
        img.thumbnail((thumb_w, thumb_h), Image.LANCZOS)
        paste_x = x + (thumb_w - img.width) // 2
        paste_y = y + (thumb_h - img.height) // 2
        canvas.paste(img, (paste_x, paste_y), img)

        if draw and font:
            # 标签截断，避免相邻单元格文字重叠
            max_label_w = thumb_w
            truncated = label
            bbox = draw.textbbox((0, 0), truncated, font=font)
            while bbox[2] - bbox[0] > max_label_w and len(truncated) > 3:
                truncated = truncated[:-1]
                bbox = draw.textbbox((0, 0), truncated + '…', font=font)
            if bbox[2] - bbox[0] > max_label_w:
                truncated = truncated[:3] + '…'
            else:
                truncated = truncated + ('…' if truncated != label else '')
            draw.text((x, y + thumb_h), truncated, fill=(0, 0, 0, 255), font=font)

    canvas.save(output_path, 'PNG')
    print(f'[INFO] 对照图已保存: {output_path}')


# 血脉映射表：按 (row, col) 映射到输出文件名和元数据
# row 从上到下 0-6，col 从左到右 0-3
BLOODLINE_MAP = {
    (0, 0): ('草', 'grass', 'type', 'bloodline_grass.png'),
    (0, 1): ('虫', 'bug', 'type', 'bloodline_bug.png'),
    (0, 2): ('电', 'electric', 'type', 'bloodline_electric.png'),
    (0, 3): ('毒', 'poison', 'type', 'bloodline_poison.png'),
    (1, 0): ('光', 'light', 'type', 'bloodline_light.png'),
    (1, 1): ('幻', 'phantom', 'type', 'bloodline_phantom.png'),
    (1, 2): ('火', 'fire', 'type', 'bloodline_fire.png'),
    (1, 3): ('恶', 'dark', 'type', 'bloodline_dark.png'),
    (2, 0): ('普', 'normal', 'type', 'bloodline_normal.png'),
    (2, 1): ('奇异', None, 'special', 'bloodline_special_qiyi.png'),
    (2, 2): ('机械', 'machine', 'type', 'bloodline_machine.png'),
    (2, 3): ('龙', 'dragon', 'type', 'bloodline_dragon.png'),
    (3, 0): ('Boss', None, 'boss', 'bloodline_boss.png'),
    (3, 1): ('地', 'ground', 'type', 'bloodline_ground_1.png'),
    (3, 2): ('水', 'water', 'type', 'bloodline_water.png'),
    (3, 3): ('萌', 'cute', 'type', 'bloodline_cute.png'),
    (4, 0): ('首领', None, 'leader', 'bloodline_leader_shouling.png'),
    (4, 1): ('污染', None, 'special', 'bloodline_special_wuran.png'),
    (4, 2): ('武', 'fighting', 'type', 'bloodline_fighting.png'),
    (4, 3): ('幽', 'ghost', 'type', 'bloodline_ghost.png'),
    (5, 0): ('地', 'ground', 'type', 'bloodline_ground_2.png'),
    (5, 1): ('冰', 'ice', 'type', 'bloodline_ice.png'),
    (5, 2): ('其他1', None, 'unknown', 'bloodline_unknown_1.png'),
    (5, 3): ('其他2', None, 'unknown', 'bloodline_unknown_2.png'),
    (6, 0): ('翼', 'flying', 'type', 'bloodline_flying.png'),
}


def detect_components(img: Image.Image) -> list[tuple[int, int, int, int]]:
    """用连通组件检测找出图集中每个独立图标的 bbox。

    返回：[(x0, y0, x1, y1), ...]，按 (y, x) 排序
    """
    arr = np.array(img.convert('RGBA'))
    alpha = arr[:, :, 3]
    binary = alpha > ALPHA_THRESHOLD

    structure = np.ones((3, 3), dtype=bool)
    labeled, num_components = ndimage.label(binary, structure=structure)
    slices = ndimage.find_objects(labeled)

    components = []
    for i, sl in enumerate(slices, start=1):
        if sl is None:
            continue
        y_slice, x_slice = sl
        x0, x1 = x_slice.start, x_slice.stop
        y0, y1 = y_slice.start, y_slice.stop

        component_mask = labeled[sl] == i
        pixel_count = int(component_mask.sum())
        if pixel_count < MIN_PIXELS:
            continue

        components.append((x0, y0, x1, y1))

    # 按从上到下、从左到右排序
    return sorted(components, key=lambda c: (c[1], c[0]))


def group_into_rows(components: list, row_tolerance: int = 40) -> list[list[tuple]]:
    """把组件按 y 坐标分组为行。

    同一行的图标 y 坐标接近（容差 row_tolerance）。
    """
    rows: list[list[tuple]] = []
    current_row: list[tuple] = []
    current_y = -1

    for comp in components:
        _, y0, _, _ = comp
        if current_y < 0 or abs(y0 - current_y) > row_tolerance:
            if current_row:
                rows.append(current_row)
            current_row = [comp]
            current_y = y0
        else:
            current_row.append(comp)

    if current_row:
        rows.append(current_row)

    # 每行内部按 x 坐标排序
    for row in rows:
        row.sort(key=lambda c: c[0])

    return rows


def calculate_phash(img: Image.Image, hash_size: int = 8) -> str:
    """计算图片的感知哈希（pHash）。"""
    # IMP-04 插值一致性修正（2026-07-28）：
    # 旧实现：先灰度再缩放，PIL LANCZOS → 与 Dart 端（先缩放再灰度，cubic）不一致
    # 新实现：先缩放（保持彩色），再灰度，PIL BICUBIC
    #   - PIL Image.BICUBIC ≈ Dart image 包 Interpolation.cubic（Catmull-Rom 双三次）
    #   - 先缩放再灰度的顺序与 Dart phash_matcher.dart 完全一致
    img_resized = img.resize((32, 32), Image.BICUBIC)
    img_small = img_resized.convert('L')
    pixels = list(img_small.getdata())
    matrix = []
    for i in range(32):
        row = []
        for j in range(32):
            row.append(pixels[i * 32 + j])
        matrix.append(row)

    def dct_1d(signal: list) -> list:
        N = len(signal)
        result = [0.0] * N
        for k in range(N):
            total = 0.0
            for n in range(N):
                total += signal[n] * math.cos(math.pi * (2 * n + 1) * k / (2 * N))
            result[k] = total * math.sqrt(2.0 / N)
            if k == 0:
                result[k] *= math.sqrt(0.5)
        return result

    dct_rows = [dct_1d(matrix[i]) for i in range(32)]
    dct_cols = []
    for j in range(32):
        col = [dct_rows[i][j] for i in range(32)]
        dct_cols.append(dct_1d(col))

    dct_matrix = []
    for i in range(32):
        row = [dct_cols[j][i] for j in range(32)]
        dct_matrix.append(row)

    low_freq = []
    for i in range(8):
        for j in range(8):
            low_freq.append(dct_matrix[i][j])

    avg = sum(low_freq[1:]) / (len(low_freq) - 1)
    bits = []
    for i, val in enumerate(low_freq):
        if i == 0:
            bits.append(0)
        else:
            bits.append(1 if val > avg else 0)

    hash_str = ''
    for i in range(0, 64, 4):
        nibble = bits[i] * 8 + bits[i + 1] * 4 + bits[i + 2] * 2 + bits[i + 3]
        hash_str += format(nibble, 'x')

    return hash_str


def main():
    print(f'[INFO] 加载血脉图标集: {INPUT_IMAGE}')
    if not INPUT_IMAGE.exists():
        print(f'[ERROR] 输入文件不存在: {INPUT_IMAGE}')
        return

    img = Image.open(INPUT_IMAGE)
    if img.mode != 'RGBA':
        img = img.convert('RGBA')

    img_w, img_h = img.size
    print(f'[INFO] 图片尺寸: {img_w}×{img_h}, 模式: {img.mode}')

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    PHASH_OUTPUT.parent.mkdir(parents=True, exist_ok=True)

    # 1. 检测连通组件，仅用于定位行位置（图集行高不均匀，不能直接用组件 bbox 裁剪）
    components = detect_components(img)
    print(f'[INFO] 检测到 {len(components)} 个有效图标组件')

    # 2. 按行分组
    rows = group_into_rows(components, row_tolerance=40)
    print(f'[INFO] 按位置分组为 {len(rows)} 行')
    if len(rows) != 7:
        print(f'[WARN] 期望检测到 7 行，实际 {len(rows)} 行，请检查源图')

    # 3. 按行列映射并保存
    # 使用连通组件的 bbox 而不是固定网格，避免切到图标主体；
    # 在 bbox 外增加少量边距，保留抗锯齿边缘和原始透明边距。
    PADDING = 2
    phash_entries = []
    extracted_count = 0
    skipped_count = 0
    contact_icons: list[tuple[str, Image.Image]] = []

    for row_idx, row in enumerate(rows):
        for col_idx, (x0, y0, x1, y1) in enumerate(row):
            key = (row_idx, col_idx)
            if key not in BLOODLINE_MAP:
                print(f'[WARN] r{row_idx + 1}c{col_idx + 1}: 未在映射表中定义，跳过')
                skipped_count += 1
                continue

            label, element_type, bloodline_type, filename = BLOODLINE_MAP[key]

            # 在检测到的 bbox 基础上增加边距，避免切边
            cx0 = max(0, x0 - PADDING)
            cy0 = max(0, y0 - PADDING)
            cx1 = min(img_w, x1 + PADDING)
            cy1 = min(img_h, y1 + PADDING)
            cell = img.crop((cx0, cy0, cx1, cy1))

            if cell.size[0] < 2 or cell.size[1] < 2:
                print(f'[WARN] r{row_idx + 1}c{col_idx + 1} ({label}): 内容为空，跳过')
                skipped_count += 1
                continue

            output_path = OUTPUT_DIR / filename
            cell.save(output_path, 'PNG')
            print(
                f'[OK] r{row_idx + 1}c{col_idx + 1} ({label}): '
                f'{cell.size[0]}×{cell.size[1]} → {filename}'
            )

            phash = calculate_phash(cell)
            phash_entries.append({
                'file': filename,
                'label': label,
                'grid_position': f'r{row_idx + 1}c{col_idx + 1}',
                'element_type': element_type,
                'bloodline_type': bloodline_type,
                'phash': phash,
                'bbox': [x0, y0, x1, y1],
            })
            extracted_count += 1
            contact_icons.append((filename.replace('bloodline_', '').replace('.png', ''), cell.copy()))

    # 4. 输出 pHash 特征库
    phash_data = {
        'version': 2,
        'generated_at': '2026-07-28',
        'source_image': str(INPUT_IMAGE.relative_to(PROJECT_ROOT)),
        'total_icons': len(phash_entries),
        'icons': phash_entries,
    }

    with open(PHASH_OUTPUT, 'w', encoding='utf-8') as f:
        json.dump(phash_data, f, ensure_ascii=False, indent=2)

    # 5. 生成对照图
    contact_path = PROJECT_ROOT / 'temp_references' / 'icon_identification' / '_bloodline_contact.png'
    contact_path.parent.mkdir(parents=True, exist_ok=True)
    generate_contact_sheet(contact_icons, contact_path, columns=5, cell_size=(80, 80))

    print(f'\n[完成] 提取 {extracted_count} 个血脉图标, 跳过 {skipped_count} 个')
    print(f'[完成] pHash 特征库: {PHASH_OUTPUT}')
    print(f'[完成] 图标目录: {OUTPUT_DIR}')
    print(f'[完成] 对照图: {contact_path}')


if __name__ == '__main__':
    main()
