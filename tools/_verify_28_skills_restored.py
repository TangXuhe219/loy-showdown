"""验证 28 个问题技能图标恢复结果，生成对照图。

验证内容：
  1. 检查所有 28 个技能的图标文件是否存在
  2. 检查每个文件的不透明度（确认是 Bwiki 原始版本，而非误处理版本）
  3. 生成对照图（contact sheet）供用户确认

输出：
  - 控制台：每个技能的文件状态和不透明度统计
  - 对照图：temp_references/icon_identification/_28_skills_restored.png
"""
import sqlite3
import sys
from pathlib import Path

try:
    from PIL import Image
    import numpy as np
except ImportError:
    print('请安装依赖: pip install Pillow numpy')
    sys.exit(1)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
SKILLS_DIR = PROJECT_ROOT / 'assets' / 'icons' / 'skills'
OUTPUT_DIR = PROJECT_ROOT / 'temp_references' / 'icon_identification'
OUTPUT_CONTACT = OUTPUT_DIR / '_28_skills_restored.png'

# 28 个问题技能名单
TARGET_SKILLS = [
    '暗箱操作', '超维投射', '超新星馈赠', '持续高温', '虫击', '导电撞击',
    '防反', '肥皂泡', '复写', '光之矛', '借用', '激怒', '快速移动', '雷暴',
    '泥浆铠甲', '取念', '闪光', '水刃', '偷袭', '无畏之心', '械斗', '血气',
    '虚假破产', '应激反应', '硬门', '远程访问', '增程电池', '折射',
]

# 从数据库查询技能名 → 拼音文件名映射
# 复用 bwiki_common.normalize_pinyin 计算文件名
sys.path.insert(0, str(PROJECT_ROOT / 'tools'))
from bwiki_common import normalize_pinyin


def check_opacity(img: Image.Image) -> dict:
    """检查图像不透明度统计。

    Returns:
        {'mode': str, 'non_opaque_ratio': float, 'has_alpha': bool}
    """
    if img.mode != 'RGBA':
        return {'mode': img.mode, 'non_opaque_ratio': 0.0, 'has_alpha': False}

    alpha = np.array(img)[:, :, 3]
    non_opaque = int((alpha < 255).sum())
    ratio = non_opaque / alpha.size
    return {'mode': img.mode, 'non_opaque_ratio': ratio, 'has_alpha': True}


def make_contact_sheet(images_info: list, cols: int = 6, cell_size: tuple = (96, 96)) -> Image.Image:
    """生成对照图（contact sheet）。

    Args:
        images_info: [(name, filename, img), ...] 列表
        cols: 每行显示的图标数
        cell_size: 每个单元格的尺寸 (width, height)

    Returns:
        PIL.Image 对象
    """
    from PIL import ImageDraw, ImageFont

    rows = (len(images_info) + cols - 1) // cols
    label_height = 20  # 标签区域高度
    cell_w, cell_h = cell_size
    total_w = cols * cell_w
    total_h = rows * (cell_h + label_height)

    # 创建白色背景画布
    sheet = Image.new('RGB', (total_w, total_h), 'white')
    draw = ImageDraw.Draw(sheet)

    # 尝试加载字体（失败则用默认字体）
    try:
        font = ImageFont.truetype('simhei.ttf', 12)
    except (IOError, OSError):
        try:
            font = ImageFont.truetype('C:/Windows/Fonts/simhei.ttf', 12)
        except (IOError, OSError):
            font = ImageFont.load_default()

    for i, (name, filename, img) in enumerate(images_info):
        row = i // cols
        col = i % cols
        x = col * cell_w
        y = row * (cell_h + label_height)

        # 缩放图标到单元格尺寸（保持比例，居中）
        img_copy = img.copy()
        if img_copy.mode != 'RGBA':
            img_copy = img_copy.convert('RGBA')
        img_copy.thumbnail((cell_w - 4, cell_h - 4))
        # 居中粘贴
        paste_x = x + (cell_w - img_copy.width) // 2
        paste_y = y + (cell_h - img_copy.height) // 2
        sheet.paste(img_copy, (paste_x, paste_y), img_copy)

        # 绘制技能名标签
        draw.text((x + 2, y + cell_h - label_height + 2), name, fill='black', font=font)

    return sheet


def main():
    # 查询数据库，确认所有 28 个技能的 icon_url 和 icon_local_path 已更新
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()
    placeholders = ','.join('?' * len(TARGET_SKILLS))
    cur.execute(
        f'SELECT name, game_skill_id, icon_url, icon_local_path '
        f'FROM skills WHERE name IN ({placeholders}) ORDER BY name',
        TARGET_SKILLS,
    )
    rows = cur.fetchall()
    conn.close()

    print(f'=== 28 个问题技能图标恢复验证 ===\n')
    print(f'{"name":<10}{"status":<10}{"opacity":<12}{"size":<12}{"filename"}')
    print('-' * 100)

    images_info = []
    missing = []
    no_url = []
    stats = {'ok': 0, 'missing': 0, 'no_url': 0, 'no_alpha': 0}

    for name, gid, icon_url, local_path in rows:
        if not icon_url or not local_path:
            print(f'{name:<10}{"NO_URL":<10}{"-":<12}{"-":<12}-')
            no_url.append(name)
            stats['no_url'] += 1
            continue

        local_full = PROJECT_ROOT / local_path
        if not local_full.exists():
            print(f'{name:<10}{"MISSING":<10}{"-":<12}{"-":<12}{local_path}')
            missing.append(name)
            stats['missing'] += 1
            continue

        try:
            img = Image.open(local_full)
            opacity = check_opacity(img)
            opacity_str = f'{opacity["non_opaque_ratio"]*100:.1f}%' if opacity['has_alpha'] else '0% (无alpha)'
            size_str = f'{img.size[0]}x{img.size[1]}'
            print(f'{name:<10}{"OK":<10}{opacity_str:<12}{size_str:<12}{local_full.name}')

            images_info.append((name, local_full.name, img))
            stats['ok'] += 1
            if not opacity['has_alpha']:
                stats['no_alpha'] += 1
        except Exception as e:
            print(f'{name:<10}{"ERROR":<10}{"-":<12}{"-":<12}{e}')
            stats['missing'] += 1

    # 汇总统计
    print(f'\n=== 汇总统计 ===')
    print(f'总数: {len(rows)}')
    print(f'成功: {stats["ok"]}')
    print(f'缺失文件: {stats["missing"]}')
    print(f'无 URL: {stats["no_url"]}')
    print(f'无 alpha 通道: {stats["no_alpha"]}')

    if missing:
        print(f'\n[WARN] 缺失文件: {missing}')
    if no_url:
        print(f'\n[WARN] 无 URL: {no_url}')

    # 生成对照图
    if images_info:
        OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        sheet = make_contact_sheet(images_info, cols=6, cell_size=(100, 100))
        sheet.save(OUTPUT_CONTACT)
        print(f'\n对照图已生成: {OUTPUT_CONTACT}')
        print(f'  尺寸: {sheet.size}')
    else:
        print(f'\n[WARN] 没有可用的图标，跳过对照图生成')


if __name__ == '__main__':
    main()
