"""
文本模板 pHash 特征库生成脚本

使用游戏字体 roco-kingdom-sans.ttf 渲染文本（黑字白底），
计算 pHash，输出 JSON 特征库，供运行时 TemplateMatcher 使用。

输入：
  - assets/seed_data/pets.json（精灵名）
  - assets/seed_data/skills.json（技能名）
  - lib/models/pet_nature.dart（性格名 — 提取前 2 字）
  - temp_references/fonts/roco-kingdom-sans.ttf（游戏字体）

输出：
  - assets/seed_data/text_templates.json

pHash 一致性说明（IMP-04，2026-07-28）：
  - 渲染为黑字白底（等价于二值化后的效果）
  - pHash 计算流程与 generate_sprite_phash.py 完全一致：
    先缩放（BICUBIC）→ 再灰度 → DCT → 取 8×8 低频 → 二值化
  - 与 Dart 端 PhashMatcher.computePhash 的处理顺序和插值方式一致

用法：
  python tools/generate_text_templates.py
"""

import os
import re
import sys
import json
import math
from PIL import Image, ImageDraw, ImageFont

# ── 路径配置 ──
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
FONT_PATH = os.path.join(
    PROJECT_ROOT, 'temp_references', 'fonts', 'roco-kingdom-sans.ttf'
)
PETS_JSON = os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'pets.json')
SKILLS_JSON = os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'skills.json')
NATURE_DART = os.path.join(
    PROJECT_ROOT, 'lib', 'models', 'pet_nature.dart'
)
OUTPUT_JSON = os.path.join(
    PROJECT_ROOT, 'assets', 'seed_data', 'text_templates.json'
)

# ── 渲染参数 ──
# 字体大小（像素）。截图文字通常 20-30px 高（1080p），
# 渲染时取 36px 以获得清晰边缘，pHash 会缩放到 32×32 所以原始大小不影响。
RENDER_FONT_SIZE = 36
RENDER_PADDING = 6  # 四周留白（像素）


# ═════════════════════════════════════════════════════════════════════════
# pHash 计算（与 generate_sprite_phash.py / phash_matcher.dart 完全一致）
# ═════════════════════════════════════════════════════════════════════════

def calculate_phash(img, hash_size=8):
    """
    计算图片的感知哈希（pHash）。
    算法：缩放→灰度→DCT→取低频→二值化→64bit哈希

    与 Dart PhashMatcher.computePhash 一致：
    - 先缩放（BICUBIC），再灰度
    - DCT-II 公式
    - 排除 DC 分量后取平均值作为二值化阈值
    """
    # 1. 缩放到 32×32（PIL BICUBIC ≈ Dart Interpolation.cubic）
    img_resized = img.resize((32, 32), Image.BICUBIC)
    img_small = img_resized.convert('L')

    # 2. 获取像素值
    pixels = list(img_small.getdata())
    matrix = []
    for i in range(32):
        row = []
        for j in range(32):
            row.append(pixels[i * 32 + j])
        matrix.append(row)

    # 3. 计算 2D DCT
    def dct_1d(signal):
        N = len(signal)
        result = [0.0] * N
        for k in range(N):
            total = 0.0
            for n in range(N):
                total += signal[n] * math.cos(
                    math.pi * (2 * n + 1) * k / (2 * N)
                )
            result[k] = total * math.sqrt(2.0 / N)
            if k == 0:
                result[k] *= math.sqrt(0.5)
        return result

    # 行 DCT
    dct_rows = [dct_1d(matrix[i]) for i in range(32)]

    # 列 DCT
    dct_cols = []
    for j in range(32):
        col = [dct_rows[i][j] for i in range(32)]
        dct_cols.append(dct_1d(col))

    # 重组为 32×32 DCT 矩阵
    dct_matrix = []
    for i in range(32):
        row = [dct_cols[j][i] for j in range(32)]
        dct_matrix.append(row)

    # 4. 取左上角 8×8
    low_freq = []
    for i in range(8):
        for j in range(8):
            low_freq.append(dct_matrix[i][j])

    # 5. 计算平均值（排除 DC 分量）
    avg = sum(low_freq[1:]) / (len(low_freq) - 1)

    # 6. 二值化
    bits = []
    for i, val in enumerate(low_freq):
        if i == 0:
            bits.append(0)
        else:
            bits.append(1 if val > avg else 0)

    # 7. 转为十六进制字符串
    hash_str = ''
    for i in range(0, 64, 4):
        nibble = (
            bits[i] * 8
            + bits[i + 1] * 4
            + bits[i + 2] * 2
            + bits[i + 3]
        )
        hash_str += format(nibble, 'x')

    return hash_str


# ═════════════════════════════════════════════════════════════════════════
# 文本渲染
# ═════════════════════════════════════════════════════════════════════════

def render_text_image(text, font_path, font_size, padding):
    """
    用游戏字体渲染文本为黑字白底图片。

    渲染为纯黑（0,0,0）文字 + 纯白（255,255,255）背景，
    等价于 TemplateMatcher._binarize 处理后的效果。
    pHash 计算时无需再次二值化。
    """
    font = ImageFont.truetype(font_path, font_size)

    # 计算文字边界
    bbox = font.getbbox(text)
    text_left = bbox[0]
    text_top = bbox[1]
    text_width = bbox[2] - bbox[0]
    text_height = bbox[3] - bbox[1]

    # 创建白底图片（留 padding）
    img_width = text_width + padding * 2
    img_height = text_height + padding * 2
    img = Image.new('RGB', (img_width, img_height), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    # 绘制黑色文字
    # bbox 的 left/top 可能为负（字体有伸出基线的部分），
    # 需要偏移使文字完整可见
    draw_x = padding - text_left
    draw_y = padding - text_top
    draw.text((draw_x, draw_y), text, fill=(0, 0, 0), font=font)

    return img


# ═════════════════════════════════════════════════════════════════════════
# 数据源解析
# ═════════════════════════════════════════════════════════════════════════

def load_pet_names(pets_json_path):
    """从 pets.json 提取去重的精灵名列表。"""
    with open(pets_json_path, 'r', encoding='utf-8') as f:
        data = json.load(f)

    names = set()
    for pet in data.get('pets', []):
        name = pet.get('name', '').strip()
        if name:
            names.add(name)

    # 同时提取所有形态的 pet_name（可能有多形态精灵名称不同）
    for pet in data.get('pets', []):
        for form in pet.get('forms', []):
            form_pet_name = form.get('pet_name', '').strip()
            if form_pet_name:
                names.add(form_pet_name)

    return sorted(names)


def load_skill_names(skills_json_path):
    """从 skills.json 提取去重的技能名列表。"""
    with open(skills_json_path, 'r', encoding='utf-8') as f:
        data = json.load(f)

    names = set()
    for skill in data.get('skills', []):
        name = skill.get('name', '').strip()
        if name:
            names.add(name)

    return sorted(names)


def load_nature_names(nature_dart_path):
    """
    从 pet_nature.dart 提取性格名（取前 2 字）。

    性格名格式如 "固执 物攻+ 魔攻-"，取空格前的部分作为性格标识。
    共 30 种性格，每种前 2 字唯一。
    """
    with open(nature_dart_path, 'r', encoding='utf-8') as f:
        content = f.read()

    # 匹配 name: '...' 中的性格名
    pattern = r"name:\s*'([^']+)'"
    matches = re.findall(pattern, content)

    nature_names = set()
    for match in matches:
        # 取空格前的部分（如 "固执 物攻+ 魔攻-" → "固执"）
        name = match.split(' ')[0].strip()
        if name and len(name) >= 2:
            nature_names.add(name)

    return sorted(nature_names)


# ═════════════════════════════════════════════════════════════════════════
# 主流程
# ═════════════════════════════════════════════════════════════════════════

def main():
    # 检查字体文件
    if not os.path.exists(FONT_PATH):
        print(f'[ERROR] 字体文件不存在: {FONT_PATH}')
        sys.exit(1)

    # 加载数据源
    print(f'[INFO] 加载精灵名: {PETS_JSON}')
    pet_names = load_pet_names(PETS_JSON)
    print(f'[INFO] 精灵名数量: {len(pet_names)}')

    print(f'[INFO] 加载技能名: {SKILLS_JSON}')
    skill_names = load_skill_names(SKILLS_JSON)
    print(f'[INFO] 技能名数量: {len(skill_names)}')

    print(f'[INFO] 加载性格名: {NATURE_DART}')
    nature_names = load_nature_names(NATURE_DART)
    print(f'[INFO] 性格名数量: {len(nature_names)}')

    # 渲染并计算 pHash
    templates = []
    errors = []

    def process_batch(category, texts, category_label):
        """渲染一批文本并计算 pHash。"""
        print(f'\n[INFO] 渲染{category_label}模板 ({len(texts)} 个)...')
        for i, text in enumerate(texts):
            try:
                img = render_text_image(
                    text, FONT_PATH, RENDER_FONT_SIZE, RENDER_PADDING
                )
                phash = calculate_phash(img)
                templates.append({
                    'category': category,
                    'text': text,
                    'phash': phash,
                    'width': img.width,
                    'height': img.height,
                })
            except Exception as e:
                errors.append(f'{category_label} "{text}": {e}')

            if (i + 1) % 200 == 0:
                print(f'[PROGRESS] {category_label}: {i + 1}/{len(texts)}')

    process_batch('pet_name', pet_names, '精灵名')
    process_batch('skill_name', skill_names, '技能名')
    process_batch('nature', nature_names, '性格名')

    # 输出 JSON
    output_data = {
        'version': 1,
        'generated_at': '2026-07-28',
        'font': 'roco-kingdom-sans.ttf',
        'font_size': RENDER_FONT_SIZE,
        'padding': RENDER_PADDING,
        'total_templates': len(templates),
        'categories': {
            'pet_name': len(pet_names),
            'skill_name': len(skill_names),
            'nature': len(nature_names),
        },
        'templates': templates,
    }

    os.makedirs(os.path.dirname(OUTPUT_JSON), exist_ok=True)
    with open(OUTPUT_JSON, 'w', encoding='utf-8') as f:
        json.dump(output_data, f, ensure_ascii=False, indent=2)

    print(f'\n{"=" * 60}')
    print(f'[完成] 模板总数: {len(templates)}')
    print(f'  - 精灵名: {len(pet_names)}')
    print(f'  - 技能名: {len(skill_names)}')
    print(f'  - 性格名: {len(nature_names)}')
    if errors:
        print(f'[警告] 渲染失败 {len(errors)} 个:')
        for err in errors[:10]:
            print(f'  - {err}')
    print(f'[完成] 输出: {OUTPUT_JSON}')


if __name__ == '__main__':
    main()
