"""分析 BuffIcon 切割图标特征，生成"建议匹配清单"用于人工核对。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

cut_buff_icons.py 已将 BuffIcon.webp 切成 247 张独立图标（raw/_grid_r{row}_c{col}.png）。
但 .uasset 缺失，无法自动获得 icon_id → 网格位置的 UV 映射，必须人工识别。

本脚本辅助人工识别：
1. 分析每张图标的特征（主色调、尺寸、颜色分类）
2. 基于 38 个标准名 + 期望颜色特征，给出 top-5 候选图标
3. 生成 CSV 模板（用户填写最终位置）+ MD 报告（人类可读）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
输出文件
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- temp_references/icon_identification/icon_features.csv
    每张图标的特征档案（位置、尺寸、主色、颜色分类）
- temp_references/icon_identification/suggested_matches.csv
    38 个标准名 + top-5 候选 + 用户填写列（grid_position / confirmed / notes）
- temp_references/icon_identification/suggested_matches.md
    人类可读的建议清单，按标准名分组列出候选

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    py tools/analyze_buff_icons.py            # 完整分析 + 生成所有输出
    py tools/analyze_buff_icons.py --features # 仅生成 icon_features.csv
    py tools/analyze_buff_icons.py --suggest  # 仅生成建议清单（依赖 icon_features.csv）
"""
import argparse
import csv
import json
import logging
from collections import Counter
from pathlib import Path

import numpy as np
from PIL import Image

# ══════════════════════════════════════════════════════════════
# 路径配置
# ══════════════════════════════════════════════════════════════

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'raw'
BUFF_CONF_PATH = (
    PROJECT_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
    / 'data'
    / 'BinData'
    / 'BUFF_CONF.json'
)

OUTPUT_DIR = PROJECT_ROOT / 'temp_references' / 'icon_identification'
FEATURES_CSV = OUTPUT_DIR / 'icon_features.csv'
SUGGEST_CSV = OUTPUT_DIR / 'suggested_matches.csv'
SUGGEST_MD = OUTPUT_DIR / 'suggested_matches.md'

# ══════════════════════════════════════════════════════════════
# 38 个标准名 + 期望颜色特征
# ══════════════════════════════════════════════════════════════
#
# 颜色期望基于"通用游戏图标设计约定"+ BUFF_CONF.json 中的 name 语义推断：
# - 增益（buff）：暖色为主（红/橙/黄），向上箭头/星/盾
# - 减益（debuff）：冷色或对比色，向下箭头/骷髅/裂纹
# - 印记（mark）：与对应元素相关（毒=紫，电=黄，水=蓝，草=绿，火=红）
#
# expected_colors 按优先级排序，用于候选评分（命中第 1 个色 +3 分，第 2 个 +2 分，第 3 个 +1 分）。
# expected_shape 是辅助提示（不参与自动评分，仅写入 MD 报告供用户参考）。

STANDARD_ICONS: dict[str, dict] = {
    # ── Buff 增益（12 个）──
    'buff_attack': {
        'term': '物攻增加',
        'group': 'buff',
        'expected_colors': ['red', 'orange'],
        'expected_shape': '红色向上箭头 / 拳头',
        'candidate_icon_ids': ['800001'],
    },
    'buff_magic_attack': {
        'term': '魔攻增加',
        'group': 'buff',
        'expected_colors': ['purple', 'red'],
        'expected_shape': '紫色向上箭头 / 魔法符文',
        'candidate_icon_ids': ['800002', '830034'],
    },
    'buff_defense': {
        'term': '物防增加',
        'group': 'buff',
        'expected_colors': ['blue', 'cyan'],
        'expected_shape': '蓝色盾牌',
        'candidate_icon_ids': ['800005', '810007'],
    },
    'buff_magic_defense': {
        'term': '魔防增加',
        'group': 'buff',
        'expected_colors': ['purple', 'blue'],
        'expected_shape': '紫色盾牌 / 紫色护盾',
        'candidate_icon_ids': ['800006'],
    },
    'buff_speed': {
        'term': '速度增加',
        'group': 'buff',
        'expected_colors': ['green', 'yellow'],
        'expected_shape': '绿色翅膀 / 黄色闪电',
        'candidate_icon_ids': ['800033', '810011', '830053'],
    },
    'buff_power': {
        'term': '技能威力增加',
        'group': 'buff',
        'expected_colors': ['orange', 'yellow'],
        'expected_shape': '橙色星 / 爆发',
        'candidate_icon_ids': ['830064', '800035'],
    },
    'buff_power_percent': {
        'term': '技能威力百分比增加',
        'group': 'buff',
        'expected_colors': ['orange', 'yellow'],
        'expected_shape': '（复用 buff_power，不单独识别）',
        'candidate_icon_ids': ['830064'],
    },
    'buff_hit_count': {
        'term': '连击次数增加',
        'group': 'buff',
        'expected_colors': ['yellow', 'orange'],
        'expected_shape': '黄色多重箭头',
        'candidate_icon_ids': ['800015', '830047'],
    },
    'buff_hit_count_double': {
        'term': '连击翻倍',
        'group': 'buff',
        'expected_colors': ['orange', 'yellow'],
        'expected_shape': '暴风眼 / 双重箭头',
        'candidate_icon_ids': ['830005'],
    },
    'buff_vampirism': {
        'term': '吸血',
        'group': 'buff',
        'expected_colors': ['red', 'purple'],
        'expected_shape': '红色血滴',
        'candidate_icon_ids': ['830070'],
    },
    'buff_overdrive': {
        'term': '过载',
        'group': 'buff',
        'expected_colors': ['yellow', 'orange'],
        'expected_shape': '黄色齿轮 / 闪电过载',
        'candidate_icon_ids': ['830051'],
    },
    'buff_cost_reduction': {
        'term': '能耗减少',
        'group': 'buff',
        'expected_colors': ['blue', 'green'],
        'expected_shape': '蓝色减号 / 向下箭头',
        'candidate_icon_ids': ['830074', '810012', '830015', '830078', '830095', '830040', '830044'],
    },
    # ── Debuff 减益（13 个，引电无图标走兜底）──
    'debuff_attack_down': {
        'term': '物攻降低',
        'group': 'debuff',
        'expected_colors': ['red', 'orange'],
        'expected_shape': '红色向下箭头',
        'candidate_icon_ids': ['800003'],
    },
    'debuff_magic_attack_down': {
        'term': '魔攻降低',
        'group': 'debuff',
        'expected_colors': ['purple', 'red'],
        'expected_shape': '紫色向下箭头',
        'candidate_icon_ids': ['800004'],
    },
    'debuff_defense_down': {
        'term': '物防降低',
        'group': 'debuff',
        'expected_colors': ['blue', 'cyan'],
        'expected_shape': '蓝色盾牌裂纹 / 向下箭头',
        'candidate_icon_ids': ['800007'],
    },
    'debuff_magic_defense_down': {
        'term': '魔防降低',
        'group': 'debuff',
        'expected_colors': ['purple', 'blue'],
        'expected_shape': '紫色盾牌裂纹 / 向下箭头',
        'candidate_icon_ids': ['800008'],
    },
    'debuff_speed_down': {
        'term': '速度降低',
        'group': 'debuff',
        'expected_colors': ['green', 'cyan'],
        'expected_shape': '绿色向下箭头',
        'candidate_icon_ids': ['800034', '830050'],
    },
    'debuff_power_down': {
        'term': '技能威力降低',
        'group': 'debuff',
        'expected_colors': ['orange', 'red'],
        'expected_shape': '橙色向下箭头',
        'candidate_icon_ids': ['800036'],
    },
    'debuff_hit_count_down': {
        'term': '连击减少',
        'group': 'debuff',
        'expected_colors': ['yellow', 'orange'],
        'expected_shape': '黄色向下箭头',
        'candidate_icon_ids': ['830048'],
    },
    'debuff_cost_increase': {
        'term': '能耗增加',
        'group': 'debuff',
        'expected_colors': ['red', 'orange'],
        'expected_shape': '红色加号',
        'candidate_icon_ids': ['800011', '830031', '830072', '830026', '830027', '830013', '830081', '7090010'],
    },
    'debuff_poison': {
        'term': '中毒',
        'group': 'debuff',
        'expected_colors': ['purple', 'green'],
        'expected_shape': '紫色骷髅 / 气泡',
        'candidate_icon_ids': ['830077'],
    },
    'debuff_burn': {
        'term': '灼烧',
        'group': 'debuff',
        'expected_colors': ['red', 'orange'],
        'expected_shape': '红色火焰',
        'candidate_icon_ids': ['830071'],
    },
    'debuff_parasite': {
        'term': '寄生',
        'group': 'debuff',
        'expected_colors': ['green', 'purple'],
        'expected_shape': '绿色虫 / 藤蔓',
        'candidate_icon_ids': ['830075'],
    },
    'debuff_freeze': {
        'term': '冻结',
        'group': 'debuff',
        'expected_colors': ['cyan', 'blue'],
        'expected_shape': '蓝色冰晶',
        'candidate_icon_ids': ['830076', '830006'],
    },
    'debuff_menghua': {
        'term': '萌化',
        'group': 'debuff',
        'expected_colors': ['pink', 'yellow'],
        'expected_shape': '粉色心形 / 星星',
        'candidate_icon_ids': ['830019'],
    },
    # ── Mark 印记（13 个，dark_surge 无图标走兜底）──
    'mark_wet': {
        'term': '湿润印记',
        'group': 'mark',
        'expected_colors': ['blue', 'cyan'],
        'expected_shape': '蓝色水滴',
        'candidate_icon_ids': ['830022'],
    },
    'mark_dragon': {
        'term': '龙噬印记',
        'group': 'mark',
        'expected_colors': ['purple', 'red'],
        'expected_shape': '紫色龙形',
        'candidate_icon_ids': ['830066'],
    },
    'mark_charge': {
        'term': '蓄势印记',
        'group': 'mark',
        'expected_colors': ['yellow', 'orange'],
        'expected_shape': '黄色蓄力光球',
        'candidate_icon_ids': ['830068'],
    },
    'mark_wind': {
        'term': '风起印记',
        'group': 'mark',
        'expected_colors': ['green', 'cyan'],
        'expected_shape': '绿色风漩涡',
        'candidate_icon_ids': ['830020'],
    },
    'mark_electric': {
        'term': '蓄电印记',
        'group': 'mark',
        'expected_colors': ['yellow', 'orange'],
        'expected_shape': '黄色闪电',
        'candidate_icon_ids': ['830028'],
    },
    'mark_photo': {
        'term': '光合印记',
        'group': 'mark',
        'expected_colors': ['green', 'yellow'],
        'expected_shape': '绿色叶子 + 光',
        'candidate_icon_ids': ['830011'],
    },
    'mark_attack': {
        'term': '攻击印记',
        'group': 'mark',
        'expected_colors': ['red', 'orange'],
        'expected_shape': '红色剑 / 拳头',
        'candidate_icon_ids': ['810013'],
    },
    'mark_sprout': {
        'term': '萌芽印记',
        'group': 'mark',
        'expected_colors': ['green', 'yellow'],
        'expected_shape': '绿色嫩芽',
        'candidate_icon_ids': ['830124'],
    },
    'mark_slow': {
        'term': '减速印记',
        'group': 'mark',
        'expected_colors': ['blue', 'cyan'],
        'expected_shape': '蓝色慢符号',
        'candidate_icon_ids': ['830067'],
    },
    'mark_spirit': {
        'term': '降灵印记',
        'group': 'mark',
        'expected_colors': ['purple', 'blue'],
        'expected_shape': '紫色魂火',
        'candidate_icon_ids': ['830016'],
    },
    'mark_meteor': {
        'term': '星陨印记',
        'group': 'mark',
        'expected_colors': ['orange', 'yellow'],
        'expected_shape': '橙色陨石 / 星',
        'candidate_icon_ids': ['830030'],
    },
    'mark_poison': {
        'term': '中毒印记',
        'group': 'mark',
        'expected_colors': ['purple', 'green'],
        'expected_shape': '紫色毒气泡',
        'candidate_icon_ids': ['830029'],
    },
    'mark_thorn': {
        'term': '棘刺印记',
        'group': 'mark',
        'expected_colors': ['green', 'orange'],
        'expected_shape': '绿色刺',
        'candidate_icon_ids': ['830017'],
    },
}


# ══════════════════════════════════════════════════════════════
# 颜色分类
# ══════════════════════════════════════════════════════════════


def classify_color(rgb: tuple[int, int, int]) -> str:
    """将 RGB 颜色分类到 11 个语义色组之一。

    分类基于 RGB 阈值，简单但能反映"主色调语义"。
    """
    r, g, b = rgb[0], rgb[1], rgb[2]
    # 黑白灰优先判定
    maxv = max(r, g, b)
    minv = min(r, g, b)
    if maxv < 50:
        return 'black'
    if minv > 200 and maxv - minv < 30:
        return 'white'
    if maxv - minv < 25 and 80 <= maxv <= 200:
        return 'gray'
    # 主导色判定
    if r >= g and r >= b:  # 红主导
        if g > 150 and b < 100:
            return 'orange' if r > 200 else 'red'
        if b > 120 and g < 150:
            return 'pink' if r > 200 else 'purple'
        if g > 180 and b > 180:
            return 'yellow' if r > 200 else 'orange'
        return 'red'
    if g >= r and g >= b:  # 绿主导
        if r > 180 and b < 150:
            return 'yellow' if g > 200 else 'green'
        if b > 150 and r < 120:
            return 'cyan'
        return 'green'
    # 蓝主导
    if r > 150 and g < 150:
        return 'purple'
    if g > 150 and r < 120:
        return 'cyan'
    return 'blue'


# ══════════════════════════════════════════════════════════════
# 图标特征提取
# ══════════════════════════════════════════════════════════════


def extract_features(img: Image.Image) -> dict:
    """提取图标的视觉特征：尺寸、主色调（top-3）、颜色分类占比。

    主色调用 PIL.Image.quantize 量化到 8 色，取出现最多的 3 个非透明色。
    """
    img_rgba = img.convert('RGBA')
    arr = np.array(img_rgba)
    alpha = arr[:, :, 3]
    # 仅统计非透明像素（alpha > 30，与切割脚本一致）
    mask = alpha > 30
    if not mask.any():
        return {
            'width': img.width,
            'height': img.height,
            'pixel_count': 0,
            'dominant_colors': [],
            'color_classes': {},
            'primary_class': 'unknown',
        }

    rgb_pixels = arr[:, :, :3][mask]

    # 量化到 8 色（PIL 的 median cut）
    quantized = Image.fromarray(rgb_pixels.reshape(1, -1, 3)).quantize(colors=8, method=Image.MEDIANCUT)
    palette = quantized.getpalette()[: 8 * 3]
    palette_colors = [tuple(palette[i:i + 3]) for i in range(0, 24, 3)]

    # 统计每个量化色的像素数
    quantized_arr = np.array(quantized)
    counts = Counter(quantized_arr[0].tolist())
    total = sum(counts.values())

    # 取 top-3 颜色（按像素数降序）
    top_colors = sorted(counts.items(), key=lambda x: -x[1])[:3]
    dominant = [
        {
            'rgb': palette_colors[idx],
            'hex': '#{:02X}{:02X}{:02X}'.format(*palette_colors[idx]),
            'ratio': round(cnt / total, 3),
            'class': classify_color(palette_colors[idx]),
        }
        for idx, cnt in top_colors
    ]

    # 颜色分类占比
    class_counts: dict[str, int] = {}
    for idx, cnt in counts.items():
        cls = classify_color(palette_colors[idx])
        class_counts[cls] = class_counts.get(cls, 0) + cnt
    class_ratio = {k: round(v / total, 3) for k, v in class_counts.items()}

    # 主色分类 = 占比最高的颜色分类
    primary_class = max(class_ratio.items(), key=lambda x: x[1])[0] if class_ratio else 'unknown'

    return {
        'width': img.width,
        'height': img.height,
        'pixel_count': int(mask.sum()),
        'dominant_colors': dominant,
        'color_classes': class_ratio,
        'primary_class': primary_class,
    }


def analyze_all_icons() -> list[dict]:
    """遍历 raw/ 下所有图标，提取特征。

    Returns:
        [{filename, row, col, width, height, primary_class, color_classes_str,
          dominant_hex_1, dominant_class_1, dominant_ratio_1,
          dominant_hex_2, dominant_class_2, dominant_ratio_2,
          dominant_hex_3, dominant_class_3, dominant_ratio_3}, ...]
    """
    rows = []
    for png in sorted(RAW_DIR.glob('_grid_*.png')):
        # 解析文件名 _grid_r{row}_c{col}
        # png.stem = "_grid_r0_c5"，按 '_' 分割 = ['', 'grid', 'r0', 'c5']
        parts = png.stem.split('_')
        # parts[0]=''(空前缀), parts[1]='grid', parts[2]='r0', parts[3]='c5'
        r_str = parts[2]
        c_str = parts[3]
        row = int(r_str[1:])
        col = int(c_str[1:])

        img = Image.open(png)
        feat = extract_features(img)
        dom = feat['dominant_colors']

        def dom_at(i, key):
            if len(dom) > i:
                return dom[i][key]
            return '' if key in ('hex', 'class') else 0.0

        # 颜色分类占比字符串："red:0.45,blue:0.30,white:0.25"
        cls_str = ', '.join(
            f'{k}:{v}' for k, v in sorted(feat['color_classes'].items(), key=lambda x: -x[1])
        )

        rows.append({
            'filename': png.name,
            'row': row,
            'col': col,
            'position': f'r{row}_c{col}',
            'width': feat['width'],
            'height': feat['height'],
            'pixel_count': feat['pixel_count'],
            'primary_class': feat['primary_class'],
            'color_classes': cls_str,
            'dominant_hex_1': dom_at(0, 'hex'),
            'dominant_class_1': dom_at(0, 'class'),
            'dominant_ratio_1': dom_at(0, 'ratio'),
            'dominant_hex_2': dom_at(1, 'hex'),
            'dominant_class_2': dom_at(1, 'class'),
            'dominant_ratio_2': dom_at(1, 'ratio'),
            'dominant_hex_3': dom_at(2, 'hex'),
            'dominant_class_3': dom_at(2, 'class'),
            'dominant_ratio_3': dom_at(2, 'ratio'),
        })
    return rows


def write_features_csv(rows: list[dict]) -> None:
    """写 icon_features.csv。"""
    if not rows:
        return
    fields = list(rows[0].keys())
    with FEATURES_CSV.open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    logging.info(f'图标特征档案已写入: {FEATURES_CSV} ({len(rows)} 行)')


# ══════════════════════════════════════════════════════════════
# 建议匹配
# ══════════════════════════════════════════════════════════════


def load_buff_conf() -> dict[str, list[tuple[str, int]]]:
    """读 BUFF_CONF.json，返回 icon_id → [(name, type), ...] 映射。"""
    data = json.loads(BUFF_CONF_PATH.read_text(encoding='utf-8'))
    rows = data.get('RocoDataRows', {})
    icon_map: dict[str, list[tuple[str, int]]] = {}
    for _bid, info in rows.items():
        icon_str = info.get('icon', '')
        if 'Frames/' not in icon_str:
            continue
        icon_id = icon_str.split('Frames/')[1].split('_png')[0]
        name = info.get('name', '')
        btype = info.get('type', 0)
        if name:  # 跳过空 name 的记录
            icon_map.setdefault(icon_id, []).append((name, btype))
    return icon_map


def score_icon_for_standard(icon_feat: dict, expected_colors: list[str]) -> int:
    """给单个图标打分：颜色命中 expected_colors 越多分越高。

    评分规则：
    - primary_class 命中 expected_colors[0] → +3
    - primary_class 命中 expected_colors[1] → +2
    - dominant_class_2 命中 expected_colors[0] → +2
    - dominant_class_2 命中 expected_colors[1] → +1
    - dominant_class_3 命中 expected_colors[*] → +1
    """
    score = 0
    primary = icon_feat.get('primary_class', '')
    cls2 = icon_feat.get('dominant_class_2', '')
    cls3 = icon_feat.get('dominant_class_3', '')

    if primary == expected_colors[0]:
        score += 3
    elif len(expected_colors) > 1 and primary == expected_colors[1]:
        score += 2

    if cls2 == expected_colors[0]:
        score += 2
    elif len(expected_colors) > 1 and cls2 == expected_colors[1]:
        score += 1

    if cls3 in expected_colors:
        score += 1

    return score


def build_suggestions(icon_rows: list[dict], buff_conf: dict) -> list[dict]:
    """为每个标准名生成 top-5 候选图标。

    Returns:
        [{standard_name, term, group, expected_colors, expected_shape,
          candidate_icon_ids, top5: [(position, score, primary_class, dominant_hex), ...]}, ...]
    """
    suggestions = []
    for std_name, info in STANDARD_ICONS.items():
        expected = info['expected_colors']
        # 给每张图标打分
        scored = []
        for icon in icon_rows:
            score = score_icon_for_standard(icon, expected)
            if score > 0:
                scored.append({
                    'position': icon['position'],
                    'filename': icon['filename'],
                    'score': score,
                    'primary_class': icon['primary_class'],
                    'dominant_hex_1': icon['dominant_hex_1'],
                    'size': f"{icon['width']}x{icon['height']}",
                    'color_classes': icon['color_classes'],
                })
        # 按分数降序，同分按位置升序
        scored.sort(key=lambda x: (-x['score'], x['position']))
        top5 = scored[:5]

        # 从 BUFF_CONF 中获取候选 icon_id 的 name 列表（供用户参考）
        conf_names = []
        for iid in info['candidate_icon_ids']:
            if iid in buff_conf:
                # 去重并取前 3 个 name
                seen = set()
                for n, _t in buff_conf[iid]:
                    if n and n not in seen:
                        seen.add(n)
                        conf_names.append(f'{iid}:{n}')
                        if len(conf_names) >= 3:
                            break

        suggestions.append({
            'standard_name': std_name,
            'term': info['term'],
            'group': info['group'],
            'expected_colors': '/'.join(expected),
            'expected_shape': info['expected_shape'],
            'candidate_icon_ids': ','.join(info['candidate_icon_ids']),
            'buff_conf_names': ' | '.join(conf_names),
            'top5': top5,
        })
    return suggestions


def write_suggest_csv(suggestions: list[dict]) -> None:
    """写 suggested_matches.csv（用户填写最终位置的模板）。

    每行一个标准名，列出 top-5 候选位置，用户在 confirmed_grid_position 列填入最终选择。
    """
    fields = [
        'standard_name',
        'term',
        'group',
        'expected_colors',
        'expected_shape',
        'candidate_icon_ids',
        'buff_conf_names',
        'top5_positions',
        'top5_details',
        'confirmed_grid_position',  # 用户填写，如 r0_c5
        'confirmed',  # 用户填写 yes/no/partial
        'notes',  # 用户填写备注
    ]
    with SUGGEST_CSV.open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        for s in suggestions:
            top5_pos = ' | '.join(c['position'] for c in s['top5'])
            top5_det = ' | '.join(
                f"{c['position']}({c['score']}分,{c['primary_class']},{c['dominant_hex_1']},{c['size']})"
                for c in s['top5']
            )
            writer.writerow({
                'standard_name': s['standard_name'],
                'term': s['term'],
                'group': s['group'],
                'expected_colors': s['expected_colors'],
                'expected_shape': s['expected_shape'],
                'candidate_icon_ids': s['candidate_icon_ids'],
                'buff_conf_names': s['buff_conf_names'],
                'top5_positions': top5_pos,
                'top5_details': top5_det,
                'confirmed_grid_position': '',
                'confirmed': '',
                'notes': '',
            })
    logging.info(f'建议匹配清单已写入: {SUGGEST_CSV} ({len(suggestions)} 行)')


def write_suggest_md(suggestions: list[dict]) -> None:
    """写 suggested_matches.md（人类可读的报告）。

    章节结构：
    1. 使用方法
    2. 优先核对顺序（按颜色独特度排序，从易到难）
    3. 多对一冲突清单（哪些 top1 被多个标准名争抢）
    4. 按 group 分组的详细清单
    5. 附录：未匹配图标
    """
    # ── 颜色独特度评分（数字越大越独特，越容易识别）──
    color_uniqueness = {
        'pink': 5,    # 粉色图标最少，最易识别
        'purple': 4,  # 紫色较少
        'cyan': 4,    # 青色较少
        'orange': 3,  # 橙色中等
        'yellow': 3,
        'green': 2,   # 绿色较多
        'blue': 2,
        'red': 1,     # 红色最多，最难区分
        'gray': 1,
        'white': 1,
        'black': 1,
    }

    # 计算每个标准名的"独特度分数"（top1 主色的独特度）
    for s in suggestions:
        if s['top5']:
            top1_class = s['top5'][0]['primary_class']
            s['uniqueness'] = color_uniqueness.get(top1_class, 1)
        else:
            s['uniqueness'] = 0

    # ── 检测多对一冲突：哪些 top1 被多个标准名争抢 ──
    position_owners: dict[str, list[str]] = {}
    for s in suggestions:
        if s['top5']:
            top1_pos = s['top5'][0]['position']
            position_owners.setdefault(top1_pos, []).append(s['standard_name'])

    conflicts = {pos: owners for pos, owners in position_owners.items() if len(owners) > 1}

    lines = [
        '# Buff/Mark 图标建议匹配清单',
        '',
        f'> 自动生成于 analyze_buff_icons.py，基于颜色特征启发式匹配。',
        f'> 共 {len(suggestions)} 个标准名，按 group（buff/debuff/mark）分组。',
        f'> **请打开 [_contact_sheet.png](_contact_sheet.png) 对照确认。**',
        '',
        '## 使用方法（与 AI 协作核对）',
        '',
        '**推荐工作流**：',
        '',
        '1. 打开两个文件：',
        '   - 本文件 `suggested_matches.md`（建议清单）',
        '   - `_contact_sheet.png`（247 张图标缩略图）',
        '2. 按"优先核对顺序"章节从上到下核对（颜色独特度高的先核对）',
        '3. 在 `_contact_sheet.png` 中找到候选位置（如 `r0_c17`）的图标',
        '4. 对照"期望形状"和"BUFF_CONF 名称"判断是否匹配',
        '5. **直接在对话中告诉 AI**，格式如下：',
        '',
        '   ```',
        '   buff_attack = r0_c17',
        '   buff_defense = r0_c8',
        '   debuff_poison = r10_c2',
        '   ...',
        '   ```',
        '',
        '6. 对于不确定的，可以告诉 AI："`r0_c17` 可能是 `buff_attack` 或 `debuff_attack_down`，请帮我判断"',
        '   AI 会根据 BUFF_CONF 的 name 提示（如"物攻等级提升"vs"物攻等级降低"）辅助判断',
        '7. 对于找不到的，告诉 AI："`buff_xxx` 找不到对应图标，走兜底"',
        '8. 对于发现新术语（不在 38 标准名内），告诉 AI："`r5_c3` 是新增的 XX 印记"',
        '9. AI 收到一批确认后，会更新"已确认清单"，并提示下一批待核对',
        '10. 全部确认完成后，AI 执行批量重命名 + 移动到 `assets/icons/buffs/`',
        '',
        '---',
        '',
        '## 优先核对顺序（按颜色独特度从高到低）',
        '',
        '> 颜色越独特（粉/紫/青 > 橙/黄 > 绿/蓝 > 红），候选越少，越容易识别。',
        '> **建议从独特度 5 分的开始核对**，先把容易的搞定，剩下的红色/绿色系再慢慢区分。',
        '',
    ]

    # 按独特度降序排序
    sorted_by_uniqueness = sorted(suggestions, key=lambda x: (-x['uniqueness'], x['group'], x['standard_name']))

    lines.append('| 优先级 | 标准名 | 术语 | 分组 | 期望颜色 | Top-1 候选 | 主色 | BUFF_CONF 名称提示 |')
    lines.append('|---|---|---|---|---|---|---|---|')
    for i, s in enumerate(sorted_by_uniqueness, 1):
        if s['top5']:
            top1 = s['top5'][0]
            top1_str = f'`{top1["position"]}` ({top1["score"]}分)'
            primary = top1['primary_class']
        else:
            top1_str = '无候选'
            primary = '—'
        # BUFF_CONF 名称只取第一个（最相关的）
        conf_first = s['buff_conf_names'].split(' | ')[0] if s['buff_conf_names'] else '—'
        lines.append(
            f'| {i} | `{s["standard_name"]}` | {s["term"]} | {s["group"]} | '
            f'{s["expected_colors"]} | {top1_str} | {primary} | {conf_first} |'
        )
    lines.append('')
    lines.append('---')
    lines.append('')

    # ── 多对一冲突清单 ──
    lines.append('## 多对一冲突清单（同一 top1 被多个标准名争抢）')
    lines.append('')
    lines.append('> 以下 top1 位置被多个标准名视为最佳候选，**实际只能对应一个**。')
    lines.append('> 核对这些位置时，需要从每个标准名的 top-2/top-3 中分配。')
    lines.append('')
    if conflicts:
        lines.append('| 位置 | 被以下标准名争抢 |')
        lines.append('|---|---|')
        for pos, owners in sorted(conflicts.items(), key=lambda x: -len(x[1])):
            owners_str = ', '.join(f'`{o}`' for o in owners)
            lines.append(f'| `{pos}` ({len(owners)} 个) | {owners_str} |')
        lines.append('')
        lines.append('**冲突解决建议**：')
        lines.append('- 优先让"颜色独特度高"的标准名占据 top1')
        lines.append('- 其余标准名从 top-2/top-3 中选择，或从"未冲突的候选"中挑选')
        lines.append('- 如果 top-5 都不匹配，标记为"走兜底"')
        lines.append('')
    else:
        lines.append('（无冲突，所有 top1 都唯一）')
        lines.append('')
    lines.append('---')
    lines.append('')

    # ── 按 group 分组的详细清单 ──
    for group_name in ['buff', 'debuff', 'mark']:
        group_label = {'buff': '增益', 'debuff': '减益', 'mark': '印记'}[group_name]
        group_items = [s for s in suggestions if s['group'] == group_name]
        lines.append(f'## {group_label}（{group_name}，{len(group_items)} 个）')
        lines.append('')
        for s in group_items:
            lines.append(f'### `{s["standard_name"]}` — {s["term"]}')
            lines.append('')
            lines.append(f'- **期望颜色**: {s["expected_colors"]}')
            lines.append(f'- **期望形状**: {s["expected_shape"]}')
            lines.append(f'- **BUFF_CONF 候选 icon_id**: `{s["candidate_icon_ids"]}`')
            if s['buff_conf_names']:
                lines.append(f'- **BUFF_CONF 名称**: {s["buff_conf_names"]}')
            if s['top5']:
                lines.append(f'- **Top-5 候选图标**（按颜色匹配分降序）:')
                lines.append('')
                lines.append('| 位置 | 评分 | 主色分类 | 主色 HEX | 尺寸 | 颜色分布 |')
                lines.append('|---|---|---|---|---|---|')
                for c in s['top5']:
                    lines.append(
                        f'| `{c["position"]}` | {c["score"]} | {c["primary_class"]} | '
                        f'{c["dominant_hex_1"]} | {c["size"]} | {c["color_classes"]} |'
                    )
                lines.append('')
            else:
                lines.append('- **无颜色匹配候选**：可能需要走兜底，或图标特征与预期差异较大')
                lines.append('')
        lines.append('---')
        lines.append('')

    # 附录：未匹配图标清单
    lines.append('## 附录：未在 38 标准名期望颜色内的图标')
    lines.append('')
    lines.append('以下图标可能是"特性效果图标"或"未识别的新术语"，需要单独核对：')
    lines.append('')
    lines.append('（运行 `py tools/analyze_buff_icons.py --features` 后查看 icon_features.csv，')
    lines.append('按 primary_class 分组筛选未匹配的图标。）')
    lines.append('')

    SUGGEST_MD.write_text('\n'.join(lines), encoding='utf-8')
    logging.info(f'建议匹配报告已写入: {SUGGEST_MD}')


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════


def main() -> None:
    parser = argparse.ArgumentParser(
        description='分析 BuffIcon 切割图标特征，生成建议匹配清单'
    )
    parser.add_argument('--features', action='store_true', help='仅生成 icon_features.csv')
    parser.add_argument('--suggest', action='store_true', help='仅生成建议清单（依赖 icon_features.csv）')
    parser.add_argument('-v', '--verbose', action='store_true', help='详细日志')
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    do_features = not args.suggest
    do_suggest = not args.features

    icon_rows: list[dict] = []
    if do_features:
        logging.info('═══ 第 1 步：分析图标特征 ═══')
        if not RAW_DIR.exists():
            logging.error(f'raw/ 目录不存在: {RAW_DIR}')
            logging.error('请先运行: py tools/cut_buff_icons.py --contact-sheet')
            return
        icon_rows = analyze_all_icons()
        logging.info(f'分析完成: {len(icon_rows)} 张图标')
        write_features_csv(icon_rows)

    if do_suggest:
        logging.info('═══ 第 2 步：生成建议匹配 ═══')
        # 如果只跑了 --suggest，从 CSV 读特征
        if not icon_rows:
            if not FEATURES_CSV.exists():
                logging.error(f'icon_features.csv 不存在: {FEATURES_CSV}')
                logging.error('请先运行: py tools/analyze_buff_icons.py --features')
                return
            with FEATURES_CSV.open('r', encoding='utf-8-sig') as f:
                reader = csv.DictReader(f)
                icon_rows = list(reader)
            # 数值字段转 int/float
            for row in icon_rows:
                row['row'] = int(row['row'])
                row['col'] = int(row['col'])
                row['width'] = int(row['width'])
                row['height'] = int(row['height'])
                row['pixel_count'] = int(row['pixel_count'])
                row['dominant_ratio_1'] = float(row['dominant_ratio_1'] or 0)
                row['dominant_ratio_2'] = float(row['dominant_ratio_2'] or 0)
                row['dominant_ratio_3'] = float(row['dominant_ratio_3'] or 0)
            logging.info(f'从 CSV 读取 {len(icon_rows)} 张图标特征')

        buff_conf = load_buff_conf()
        logging.info(f'BUFF_CONF 加载完成: {len(buff_conf)} 个不同 icon_id')

        suggestions = build_suggestions(icon_rows, buff_conf)
        write_suggest_csv(suggestions)
        write_suggest_md(suggestions)

        # 打印摘要
        logging.info('═' * 60)
        logging.info('建议匹配摘要:')
        for s in suggestions:
            top1 = s['top5'][0] if s['top5'] else None
            if top1:
                logging.info(
                    f'  [{s["group"]:6s}] {s["standard_name"]:30s} {s["term"]:12s} '
                    f'→ top1: {top1["position"]} ({top1["score"]}分, {top1["primary_class"]})'
                )
            else:
                logging.info(
                    f'  [{s["group"]:6s}] {s["standard_name"]:30s} {s["term"]:12s} → 无候选'
                )

    logging.info('═══ 完成 ═══')


if __name__ == '__main__':
    main()
