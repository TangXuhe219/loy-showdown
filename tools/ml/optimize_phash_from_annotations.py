"""
基于标注数据的 pHash 优化脚本

功能：基于用户 OCR 标注数据本地训练优化 pHash 特征库，
      检测并修正与实际截图差异过大的 pHash 值。

实际实现效果：
1. 加载现有 pHash 特征库（sprite_phash.json）
2. 遍历标注数据目录，对每条标注：
   - 读取 meta.json 获取用户修正的精灵名
   - 读取裁剪图计算实际截图的 pHash（与 generate_sprite_phash.py 相同的 DCT 算法）
   - 比对现有 pHash 与截图 pHash 的汉明距离
   - 若距离 > 阈值 10，记录为"需要优化"
3. 对需要优化的精灵：收集所有标注裁剪图，计算平均 pHash（逐 bit 多数投票）
4. 输出优化后的 sprite_phash.json + training_report.html
5. 报告内容：优化前后对比、哪些精灵被修正、统计数据

pHash 算法一致性：
    本脚本复用 generate_sprite_phash.py 中的 calculate_phash 函数，
    确保截图 pHash 与原始立绘 pHash 使用完全相同的算法（先缩放再灰度、
    BICUBIC 插值、32x32 DCT、8x8 低频、排除 DC 分量、64bit 十六进制输出）。
    任何算法变更必须同步修改两处。

用法：
    python tools/ml/optimize_phash_from_annotations.py \\
        --training-data ./training_data/ \\
        --output assets/seed_data/ \\
        --report ./training_report.html

关联文档：
    - temp_references/docs/（pHash 特征库管理规范）
    - tools/generate_sprite_phash.py（pHash 生成算法来源）

前置条件：
    1. 已运行 fetch_annotations.py 拉取标注数据到 --training-data 目录
    2. assets/seed_data/sprite_phash.json 存在（由 generate_sprite_phash.py 生成）

退出码：
    0 - 优化成功
    1 - 参数错误或文件缺失
    2 - 标注数据目录为空

分层：Python 工具层，依赖 PIL（Pillow）+ 标准库。
"""

import argparse
import json
import math
import os
import sys
from collections import defaultdict
from datetime import datetime
from html import escape
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    print('请安装依赖: pip install Pillow', file=sys.stderr)
    sys.exit(1)


# ── 常量配置 ──────────────────────────────────────────────────

# 汉明距离阈值：超过此值认为 pHash 需要优化
# 64bit pHash 中，距离 10 意味着约 15.6% 的比特位不同，
# 对于同一精灵的不同截图来说属于显著差异。
HAMMING_THRESHOLD = 10

# 默认输入特征库路径（与 generate_sprite_phash.py 的 OUTPUT_JSON 对齐）
DEFAULT_SPRITE_PHASH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    'assets', 'seed_data', 'sprite_phash.json',
)


# ── pHash 计算（与 generate_sprite_phash.py 完全一致）──────────
# 任何算法变更必须同步修改 generate_sprite_phash.py 中的 calculate_phash。

def calculate_phash(img, hash_size=8):
    """计算图片的感知哈希（pHash）。

    算法：缩放→灰度→DCT→取低频→二值化→64bit哈希

    与 generate_sprite_phash.py 中的 calculate_phash 完全一致：
    - 先缩放（保持彩色）到 32x32，PIL BICUBIC
    - 再灰度 convert('L')，0.299R+0.587G+0.114B
    - 32x32 2D DCT
    - 取左上角 8x8 低频系数
    - 排除 DC 分量后计算平均值
    - 二值化生成 64bit 哈希
    - 输出 16 字符十六进制字符串

    Args:
        img: PIL.Image 实例
        hash_size: 哈希尺寸（默认 8，即 8x8=64bit）

    Returns:
        16 字符十六进制 pHash 字符串
    """
    # 1. 缩放到 32×32（先缩放再灰度，与 Dart 端 phash_matcher.dart 一致）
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
                total += signal[n] * math.cos(math.pi * (2 * n + 1) * k / (2 * N))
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
        nibble = bits[i] * 8 + bits[i + 1] * 4 + bits[i + 2] * 2 + bits[i + 3]
        hash_str += format(nibble, 'x')

    return hash_str


# ── pHash 比对工具 ────────────────────────────────────────────

def hex_to_bits(hex_str: str) -> list:
    """将 16 字符十六进制 pHash 字符串转换为 64 位 0/1 列表。

    Args:
        hex_str: 16 字符十六进制字符串（如 "112e7bf1372fcede"）

    Returns:
        64 元素的 0/1 列表
    """
    bits = []
    for ch in hex_str:
        # 将每个十六进制字符转为 4 位二进制
        val = int(ch, 16)
        bits.extend([(val >> 3) & 1, (val >> 2) & 1, (val >> 1) & 1, val & 1])
    return bits


def hamming_distance(hash1_hex: str, hash2_hex: str) -> int:
    """计算两个十六进制 pHash 字符串之间的汉明距离。

    汉明距离 = 两个等长字符串对应位置不同字符的个数。
    对于 64bit pHash，距离范围 0-64，越小越相似。

    Args:
        hash1_hex: 第一个 pHash 十六进制字符串
        hash2_hex: 第二个 pHash 十六进制字符串

    Returns:
        汉明距离（0-64），长度不匹配时返回 -1
    """
    if len(hash1_hex) != len(hash2_hex):
        return -1

    bits1 = hex_to_bits(hash1_hex)
    bits2 = hex_to_bits(hash2_hex)
    distance = sum(1 for b1, b2 in zip(bits1, bits2) if b1 != b2)
    return distance


def average_phash(hash_list: list) -> str:
    """计算多个 pHash 的平均哈希（逐 bit 多数投票）。

    对每个 bit 位置，统计所有哈希中该位为 1 的次数，
    如果超过半数则为 1，否则为 0。
    这是一种稳健的"共识哈希"计算方式，能过滤掉个别异常标注的影响。

    Args:
        hash_list: pHash 十六进制字符串列表

    Returns:
        平均后的 16 字符十六进制 pHash 字符串
    """
    if not hash_list:
        return ''

    if len(hash_list) == 1:
        return hash_list[0]

    # 收集所有哈希的 bit 矩阵
    all_bits = [hex_to_bits(h) for h in hash_list]
    num_hashes = len(all_bits)
    threshold = num_hashes / 2  # 半数阈值

    # 逐 bit 多数投票
    avg_bits = []
    for bit_idx in range(64):
        count_ones = sum(bits[bit_idx] for bits in all_bits)
        avg_bits.append(1 if count_ones > threshold else 0)

    # 转回十六进制字符串
    hash_str = ''
    for i in range(0, 64, 4):
        nibble = (
            avg_bits[i] * 8
            + avg_bits[i + 1] * 4
            + avg_bits[i + 2] * 2
            + avg_bits[i + 3]
        )
        hash_str += format(nibble, 'x')

    return hash_str


# ── 标注数据加载 ──────────────────────────────────────────────

def load_training_data(training_dir: Path) -> list:
    """加载标注数据目录中的所有标注。

    遍历 {training_dir}/{annotation_id}/ 子目录，
    读取每个子目录中的 meta.json 和 crop.png。

    Args:
        training_dir: 标注数据目录路径

    Returns:
        标注数据列表，每个元素为 dict：
        {
            'annotation_id': str,
            'corrected_pet_name': str,
            'crop_path': str (裁剪图路径，可能不存在),
            'meta': dict (完整 meta.json 内容),
        }
    """
    annotations = []

    if not training_dir.is_dir():
        print(f'[ERROR] 标注数据目录不存在: {training_dir}', file=sys.stderr)
        sys.exit(1)

    # 遍历子目录（每个子目录代表一条标注）
    for item in sorted(training_dir.iterdir()):
        if not item.is_dir():
            continue

        meta_path = item / 'meta.json'
        if not meta_path.is_file():
            print(f'[WARN] 跳过 {item.name}：缺少 meta.json', file=sys.stderr)
            continue

        try:
            with open(meta_path, 'r', encoding='utf-8') as f:
                meta = json.load(f)
        except (json.JSONDecodeError, OSError) as e:
            print(f'[WARN] 跳过 {item.name}：meta.json 解析失败: {e}', file=sys.stderr)
            continue

        # 提取用户修正的精灵名（兼容多种字段名）
        detail = meta.get('detail', meta)
        corrected_pet_name = (
            detail.get('corrected_pet_name')
            or detail.get('pet_name')
            or detail.get('user_correction')
            or ''
        )

        # 裁剪图路径
        crop_path = item / 'crop.png'
        if not crop_path.is_file():
            # 尝试其他常见扩展名
            for ext in ['.jpg', '.jpeg', '.webp', '.png']:
                alt_path = item / f'crop{ext}'
                if alt_path.is_file():
                    crop_path = alt_path
                    break
            else:
                crop_path = None

        annotations.append({
            'annotation_id': item.name,
            'corrected_pet_name': corrected_pet_name,
            'crop_path': str(crop_path) if crop_path else None,
            'meta': meta,
        })

    return annotations


# ── 优化逻辑 ──────────────────────────────────────────────────

def optimize_phash(
    sprite_phash_data: dict,
    annotations: list,
    threshold: int = HAMMING_THRESHOLD,
) -> tuple:
    """基于标注数据优化 pHash 特征库。

    流程：
    1. 构建 pet_name → sprite 列表的映射（同一精灵可能有多个形态）
    2. 对每条标注，计算截图 pHash，与对应精灵的现有 pHash 比对汉明距离
    3. 距离 > 阈值的精灵标记为"需要优化"
    4. 对需要优化的精灵，收集所有标注的 pHash，计算平均 pHash

    Args:
        sprite_phash_data: sprite_phash.json 的完整数据
        annotations: 标注数据列表（由 load_training_data 返回）
        threshold: 汉明距离阈值，超过此值认为需要优化（默认 HAMMING_THRESHOLD=10）

    Returns:
        (optimized_data, optimization_records) 元组：
        - optimized_data: 优化后的 sprite_phash 数据（深拷贝，已更新 phash）
        - optimization_records: 优化记录列表，每个元素为 dict：
          {
              'pet_name': str,
              'form_type': str,
              'form_name': str,
              'file': str,
              'old_phash': str,
              'new_phash': str,
              'hamming_distance': int (新旧 pHash 的汉明距离),
              'annotation_count': int (该精灵的标注数量),
              'max_annotation_distance': int (标注与旧 pHash 的最大距离),
              'avg_annotation_distance': float (平均距离),
          }
    """
    import copy

    # 深拷贝原始数据，避免修改原对象
    optimized_data = copy.deepcopy(sprite_phash_data)
    sprites = optimized_data.get('sprites', [])

    # 1. 构建 pet_name → sprite 索引（支持同一精灵多个形态）
    # key: pet_name, value: list of sprite dict (引用 optimized_data 中的对象)
    pet_name_to_sprites = defaultdict(list)
    for sprite in sprites:
        pet_name_to_sprites[sprite.get('pet_name', '')].append(sprite)

    # 2. 对每条标注计算截图 pHash，并按 pet_name 分组
    # key: pet_name, value: list of (annotation_id, screenshot_phash)
    pet_name_to_screenshot_hashes = defaultdict(list)
    skipped_no_name = 0
    skipped_no_crop = 0
    skipped_no_match = 0
    calc_errors = 0

    for ann in annotations:
        pet_name = ann['corrected_pet_name']
        crop_path = ann['crop_path']

        if not pet_name:
            skipped_no_name += 1
            continue

        if not crop_path:
            skipped_no_crop += 1
            continue

        # 检查是否有对应的精灵（避免处理无用的标注）
        if pet_name not in pet_name_to_sprites:
            skipped_no_match += 1
            continue

        # 计算截图 pHash
        try:
            img = Image.open(crop_path)
            screenshot_phash = calculate_phash(img)
            img.close()
        except Exception as e:
            print(f'[WARN] 标注 {ann["annotation_id"]} pHash 计算失败: {e}',
                  file=sys.stderr)
            calc_errors += 1
            continue

        pet_name_to_screenshot_hashes[pet_name].append(
            (ann['annotation_id'], screenshot_phash)
        )

    print(f'[INFO] 标注统计: 总计 {len(annotations)} 条')
    print(f'[INFO]   跳过（无精灵名）: {skipped_no_name}')
    print(f'[INFO]   跳过（无裁剪图）: {skipped_no_crop}')
    print(f'[INFO]   跳过（无匹配精灵）: {skipped_no_match}')
    print(f'[INFO]   计算失败: {calc_errors}')
    print(f'[INFO]   有效标注: {sum(len(v) for v in pet_name_to_screenshot_hashes.values())}')
    print(f'[INFO]   涉及精灵数: {len(pet_name_to_screenshot_hashes)}')

    # 3. 逐个精灵检测是否需要优化
    optimization_records = []

    for pet_name, screenshot_hashes in pet_name_to_screenshot_hashes.items():
        matching_sprites = pet_name_to_sprites[pet_name]

        for sprite in matching_sprites:
            old_phash = sprite.get('phash', '')
            if not old_phash:
                continue

            # 计算每条标注截图与现有 pHash 的汉明距离
            distances = []
            for ann_id, screenshot_phash in screenshot_hashes:
                dist = hamming_distance(old_phash, screenshot_phash)
                if dist >= 0:
                    distances.append(dist)

            if not distances:
                continue

            max_dist = max(distances)
            avg_dist = sum(distances) / len(distances)

            # 距离 > 阈值：需要优化
            if max_dist > threshold:
                # 计算平均 pHash（多数投票）
                all_hashes = [h for _, h in screenshot_hashes]
                new_phash = average_phash(all_hashes)

                # 记录优化信息
                new_old_distance = hamming_distance(old_phash, new_phash)
                record = {
                    'pet_name': pet_name,
                    'form_type': sprite.get('form_type', ''),
                    'form_name': sprite.get('form_name', ''),
                    'file': sprite.get('file', ''),
                    'old_phash': old_phash,
                    'new_phash': new_phash,
                    'hamming_distance': new_old_distance,
                    'annotation_count': len(screenshot_hashes),
                    'max_annotation_distance': max_dist,
                    'avg_annotation_distance': round(avg_dist, 2),
                }
                optimization_records.append(record)

                # 更新 pHash
                sprite['phash'] = new_phash

                print(f'[OPTIMIZE] {pet_name} ({sprite.get("form_type", "")}): '
                      f'{old_phash} → {new_phash} '
                      f'(距离={new_old_distance}, 标注数={len(screenshot_hashes)}, '
                      f'最大标注距离={max_dist})')

    # 4. 更新版本信息
    optimized_data['optimized_at'] = datetime.now().strftime('%Y-%m-%d')
    optimized_data['optimization_count'] = len(optimization_records)
    optimized_data['optimization_source'] = 'annotations'

    return optimized_data, optimization_records


# ── HTML 报告生成 ─────────────────────────────────────────────

def generate_html_report(
    optimization_records: list,
    sprite_phash_data: dict,
    annotations: list,
    output_path: Path,
) -> None:
    """生成 HTML 格式的训练优化报告。

    报告内容：
    - 概览统计（标注总数、优化数、涉及精灵数）
    - 优化详情表格（精灵名、形态、旧/新 pHash、汉明距离、标注数）
    - 优化前后 pHash 可视化对比

    Args:
        optimization_records: 优化记录列表
        sprite_phash_data: 原始 sprite_phash 数据（用于统计）
        annotations: 标注数据列表
        output_path: HTML 报告输出路径
    """
    total_sprites = sprite_phash_data.get('total_sprites', 0)
    total_annotations = len(annotations)
    optimized_count = len(optimization_records)

    # 按汉明距离降序排列（差异最大的排在前面）
    sorted_records = sorted(
        optimization_records,
        key=lambda r: r['hamming_distance'],
        reverse=True,
    )

    # 生成表格行
    table_rows = []
    for record in sorted_records:
        # pHash 可视化：将十六进制转为色块（每位用不同颜色深浅表示）
        old_visual = _phash_to_visual(record['old_phash'])
        new_visual = _phash_to_visual(record['new_phash'])

        distance_color = (
            '#e74c3c' if record['hamming_distance'] > 20
            else '#f39c12' if record['hamming_distance'] > 10
            else '#27ae60'
        )

        table_rows.append(f'''
        <tr>
            <td>{escape(record['pet_name'])}</td>
            <td>{escape(record['form_type'])}</td>
            <td>{escape(record['form_name'] or '(默认)')}</td>
            <td>{escape(record['file'])}</td>
            <td class="phash-cell"><code>{escape(record['old_phash'])}</code><br>{old_visual}</td>
            <td class="phash-cell"><code>{escape(record['new_phash'])}</code><br>{new_visual}</td>
            <td style="color: {distance_color}; font-weight: bold;">{record['hamming_distance']}</td>
            <td>{record['annotation_count']}</td>
            <td>{record['max_annotation_distance']}</td>
            <td>{record['avg_annotation_distance']}</td>
        </tr>''')

    # 汇总统计
    if optimization_records:
        avg_distance = sum(r['hamming_distance'] for r in optimization_records) / len(optimization_records)
        max_distance = max(r['hamming_distance'] for r in optimization_records)
        min_distance = min(r['hamming_distance'] for r in optimization_records)
        total_annotations_used = sum(r['annotation_count'] for r in optimization_records)
    else:
        avg_distance = max_distance = min_distance = total_annotations_used = 0

    generated_at = datetime.now().strftime('%Y-%m-%d %H:%M:%S')

    html = f'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>pHash 优化训练报告 — {generated_at}</title>
    <style>
        * {{ margin: 0; padding: 0; box-sizing: border-box; }}
        body {{
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: #f5f5f5;
            color: #333;
            padding: 24px;
            line-height: 1.6;
        }}
        h1 {{
            font-size: 24px;
            margin-bottom: 8px;
            color: #1a1a1a;
        }}
        .meta {{
            color: #888;
            font-size: 14px;
            margin-bottom: 24px;
        }}
        .summary {{
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
            gap: 16px;
            margin-bottom: 32px;
        }}
        .stat-card {{
            background: white;
            border-radius: 8px;
            padding: 20px;
            box-shadow: 0 1px 3px rgba(0,0,0,0.1);
        }}
        .stat-card .label {{
            font-size: 13px;
            color: #888;
            margin-bottom: 4px;
        }}
        .stat-card .value {{
            font-size: 28px;
            font-weight: 600;
            color: #1a1a1a;
        }}
        .stat-card.highlight .value {{
            color: #e74c3c;
        }}
        table {{
            width: 100%;
            border-collapse: collapse;
            background: white;
            border-radius: 8px;
            overflow: hidden;
            box-shadow: 0 1px 3px rgba(0,0,0,0.1);
            font-size: 14px;
        }}
        th {{
            background: #f8f8f8;
            padding: 12px 16px;
            text-align: left;
            font-weight: 600;
            color: #555;
            border-bottom: 2px solid #e0e0e0;
            white-space: nowrap;
        }}
        td {{
            padding: 12px 16px;
            border-bottom: 1px solid #f0f0f0;
            vertical-align: top;
        }}
        tr:hover {{
            background: #fafafa;
        }}
        .phash-cell code {{
            font-family: 'Courier New', monospace;
            font-size: 12px;
            color: #666;
        }}
        .phash-visual {{
            display: flex;
            margin-top: 4px;
            gap: 0;
        }}
        .phash-visual span {{
            width: 6px;
            height: 6px;
            display: inline-block;
        }}
        .no-data {{
            text-align: center;
            padding: 48px;
            color: #888;
        }}
        .section-title {{
            font-size: 18px;
            font-weight: 600;
            margin-bottom: 16px;
            color: #1a1a1a;
        }}
    </style>
</head>
<body>
    <h1>pHash 优化训练报告</h1>
    <p class="meta">生成时间: {generated_at}</p>

    <div class="summary">
        <div class="stat-card">
            <div class="label">特征库精灵总数</div>
            <div class="value">{total_sprites}</div>
        </div>
        <div class="stat-card">
            <div class="label">标注数据总数</div>
            <div class="value">{total_annotations}</div>
        </div>
        <div class="stat-card highlight">
            <div class="label">优化精灵数</div>
            <div class="value">{optimized_count}</div>
        </div>
        <div class="stat-card">
            <div class="label">使用标注总数</div>
            <div class="value">{total_annotations_used}</div>
        </div>
        <div class="stat-card">
            <div class="label">平均汉明距离</div>
            <div class="value">{avg_distance:.1f}</div>
        </div>
        <div class="stat-card">
            <div class="label">最大汉明距离</div>
            <div class="value">{max_distance}</div>
        </div>
        <div class="stat-card">
            <div class="label">最小汉明距离</div>
            <div class="value">{min_distance}</div>
        </div>
    </div>

    <h2 class="section-title">优化详情</h2>
    {'<table><thead><tr>'
        '<th>精灵名</th>'
        '<th>形态类型</th>'
        '<th>形态名</th>'
        '<th>文件</th>'
        '<th>旧 pHash</th>'
        '<th>新 pHash</th>'
        '<th>汉明距离</th>'
        '<th>标注数</th>'
        '<th>最大标注距离</th>'
        '<th>平均标注距离</th>'
        '</tr></thead><tbody>'
        + ''.join(table_rows)
        + '</tbody></table>'
        if table_rows
        else '<div class="no-data">无需优化的精灵，所有 pHash 与标注数据的汉明距离均在阈值范围内。</div>'
    }
</body>
</html>'''

    try:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with open(output_path, 'w', encoding='utf-8') as f:
            f.write(html)
        print(f'[INFO] HTML 报告已生成: {output_path}')
    except OSError as e:
        print(f'[ERROR] 写入 HTML 报告失败: {e}', file=sys.stderr)


def _phash_to_visual(hex_str: str) -> str:
    """将 pHash 十六进制字符串转换为可视化色块 HTML。

    每个 bit 用一个小方块表示：1=深色，0=浅色。
    用于在 HTML 报告中直观展示 pHash 的差异。

    Args:
        hex_str: 16 字符十六进制 pHash 字符串

    Returns:
        HTML 字符串，包含 64 个小色块
    """
    bits = hex_to_bits(hex_str)
    spans = []
    for bit in bits:
        color = '#2c3e50' if bit else '#ecf0f1'
        spans.append(f'<span style="background: {color};"></span>')
    return f'<div class="phash-visual">{"".join(spans)}</div>'


# ── 主函数 ────────────────────────────────────────────────────

def main() -> int:
    parser = argparse.ArgumentParser(
        description='基于 OCR 标注数据本地训练优化 pHash 特征库',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
示例：
  python tools/ml/optimize_phash_from_annotations.py \\
    --training-data ./training_data/ \\
    --output assets/seed_data/ \\
    --report ./training_report.html
        """,
    )
    parser.add_argument(
        '--training-data',
        required=True,
        help='标注数据目录路径（fetch_annotations.py 的 --output 目录）',
    )
    parser.add_argument(
        '--output',
        default='assets/seed_data/',
        help='优化后的 pHash JSON 输出目录（默认 assets/seed_data/）',
    )
    parser.add_argument(
        '--report',
        default='./training_report.html',
        help='HTML 报告输出路径（默认 ./training_report.html）',
    )
    parser.add_argument(
        '--sprite-phash',
        default=DEFAULT_SPRITE_PHASH,
        help=f'输入 sprite_phash.json 路径（默认 {DEFAULT_SPRITE_PHASH}）',
    )
    parser.add_argument(
        '--threshold',
        type=int,
        default=HAMMING_THRESHOLD,
        help=f'汉明距离阈值，超过此值认为需要优化（默认 {HAMMING_THRESHOLD}）',
    )
    args = parser.parse_args()

    # 1. 加载现有 pHash 特征库
    sprite_phash_path = Path(args.sprite_phash)
    if not sprite_phash_path.is_file():
        print(f'[ERROR] sprite_phash.json 不存在: {sprite_phash_path}', file=sys.stderr)
        print(f'[ERROR] 请先运行 generate_sprite_phash.py 生成特征库', file=sys.stderr)
        return 1

    print('=' * 60)
    print('optimize_phash_from_annotations.py — pHash 优化训练')
    print('=' * 60)
    print(f'标注数据目录:  {args.training_data}')
    print(f'输入特征库:    {sprite_phash_path}')
    print(f'输出目录:      {args.output}')
    print(f'HTML 报告:     {args.report}')
    print(f'汉明距离阈值:  {args.threshold}')
    print()

    try:
        with open(sprite_phash_path, 'r', encoding='utf-8') as f:
            sprite_phash_data = json.load(f)
    except (json.JSONDecodeError, OSError) as e:
        print(f'[ERROR] 加载 sprite_phash.json 失败: {e}', file=sys.stderr)
        return 1

    total_sprites = sprite_phash_data.get('total_sprites', 0)
    print(f'[INFO] 已加载特征库: {total_sprites} 个精灵条目')

    # 2. 加载标注数据
    training_dir = Path(args.training_data)
    annotations = load_training_data(training_dir)

    if not annotations:
        print(f'[ERROR] 标注数据目录为空: {training_dir}', file=sys.stderr)
        print(f'[ERROR] 请先运行 fetch_annotations.py 拉取标注数据', file=sys.stderr)
        return 2

    print(f'[INFO] 已加载标注数据: {len(annotations)} 条')
    print()

    # 3. 优化 pHash
    optimized_data, optimization_records = optimize_phash(
        sprite_phash_data=sprite_phash_data,
        annotations=annotations,
        threshold=args.threshold,
    )

    # 4. 输出优化后的 sprite_phash.json
    output_dir = Path(args.output)
    output_dir.mkdir(parents=True, exist_ok=True)
    output_json_path = output_dir / 'sprite_phash.json'

    try:
        with open(output_json_path, 'w', encoding='utf-8') as f:
            json.dump(optimized_data, f, ensure_ascii=False, indent=2)
        print(f'\n[INFO] 优化后的特征库已保存: {output_json_path}')
    except OSError as e:
        print(f'[ERROR] 保存优化后的特征库失败: {e}', file=sys.stderr)
        return 1

    # 5. 生成 HTML 报告
    report_path = Path(args.report)
    generate_html_report(
        optimization_records=optimization_records,
        sprite_phash_data=sprite_phash_data,
        annotations=annotations,
        output_path=report_path,
    )

    # 6. 输出汇总
    print()
    print('=' * 60)
    print('优化完成！')
    print('=' * 60)
    print(f'特征库精灵总数:    {total_sprites}')
    print(f'标注数据总数:      {len(annotations)}')
    print(f'优化精灵数:        {len(optimization_records)}')
    print(f'优化后特征库:      {output_json_path}')
    print(f'HTML 报告:         {report_path}')

    if optimization_records:
        print(f'\n已优化的精灵:')
        for record in optimization_records:
            print(f'  - {record["pet_name"]} ({record["form_type"]}): '
                  f'{record["old_phash"]} → {record["new_phash"]} '
                  f'(距离={record["hamming_distance"]})')

    return 0


if __name__ == '__main__':
    sys.exit(main())
