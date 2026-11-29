"""临时检查脚本（精简版）：仅输出关键验证结果。"""
import json
import os
import re
from PIL import Image
import numpy as np

BASE = r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit\output'
BUFF_CONF = os.path.join(BASE, 'data', 'BinData', 'BUFF_CONF.json')
BUFF_WEBP = os.path.join(
    BASE, 'assets', 'webp', 'Game', 'NewRoco', 'Modules', 'System', 'Common',
    'Icon', 'BuffIcon', 'Textures', 'BuffIcon.webp',
)

# ── 1. 解析 BUFF_CONF.json ──
with open(BUFF_CONF, 'r', encoding='utf-8') as f:
    data = json.load(f)

# 数据结构: {"RocoDataRows": {"20010010": {...}, ...}}
rows_dict = data.get('RocoDataRows', data if isinstance(data, dict) else {})
items = list(rows_dict.values()) if isinstance(rows_dict, dict) else rows_dict
print(f'[1] BUFF_CONF.json: {len(items)} 条 buff 定义')

# 从 icon 字段提取 icon_id，并建立 icon_id → (name, type_id, desc) 映射
icon_map = {}  # icon_id(int) → list of (name, type_id, desc)
for item in items:
    icon_str = item.get('icon', '')
    # icon 字段格式: "PaperSprite'/Game/.../Frames/800001_png.800001_png'"
    match = re.search(r'Frames/(\d+)_png', icon_str)
    if match:
        icon_id = int(match.group(1))
        name = item.get('name', '')
        type_id = item.get('type_id', '')
        desc = item.get('desc', '')
        if icon_id not in icon_map:
            icon_map[icon_id] = []
        icon_map[icon_id].append((name, type_id, desc))

print(f'[1] 去重后 icon_id 数: {len(icon_map)}')
print()

# ── 2. 验证 plan 中的 icon_id ──
PLAN_ICON_IDS = {
    800001: 'buff_attack (物攻增加)',
    800002: 'buff_magic_attack (魔攻增加)',
    800003: 'debuff_attack_down (物攻降低)',
    800004: 'debuff_magic_attack_down (魔攻降低)',
    800005: 'buff_defense (物防增加)',
    800006: 'buff_magic_defense (魔防增加)',
    800007: 'debuff_defense_down (物防降低)',
    800008: 'debuff_magic_defense_down (魔防降低)',
    800011: 'debuff_cost_increase (能耗增加)',
    800012: 'debuff_cost_increase_alt',
    800015: 'buff_hit_count_double?',
    800033: 'buff_speed (速度增加)',
    800034: 'debuff_speed_down (速度降低)',
    800036: 'debuff_power_down (技能威力降低)',
    810013: 'mark_attack (攻击印记)',
    830005: 'buff_hit_count_double (连击翻倍)',
    830011: 'mark_photo (光合印记)',
    830016: 'mark_spirit (降灵印记)',
    830017: 'mark_thorn (棘刺印记)',
    830019: 'debuff_menghua (萌化)',
    830020: 'mark_wind (风起印记)',
    830022: 'mark_wet (湿润印记)',
    830028: 'mark_electric (蓄电印记)',
    830029: 'mark_poison (中毒印记)',
    830030: 'mark_meteor (星陨印记)',
    830047: 'buff_hit_count (连击次数增加)',
    830048: 'debuff_hit_count_down (连击减少)',
    830051: 'buff_overdrive (过载)',
    830064: 'buff_power (技能威力增加)',
    830066: 'mark_dragon (龙噬印记)',
    830067: 'mark_slow (减速印记)',
    830068: 'mark_charge (蓄势印记)',
    830070: 'buff_vampirism (吸血)',
    830071: 'debuff_burn (灼烧)',
    830074: 'buff_cost_reduction (能耗减少)',
    830075: 'debuff_parasite (寄生)',
    830076: 'debuff_freeze (冻结)',
    830077: 'debuff_poison (中毒)',
    830124: 'mark_sprout (萌芽印记)',
}

print('[2] plan icon_id 验证:')
missing = []
for icon_id in sorted(PLAN_ICON_IDS):
    desc_label = PLAN_ICON_IDS[icon_id]
    if icon_id in icon_map:
        # 取第一个匹配条目
        name, type_id, buff_desc = icon_map[icon_id][0]
        count = len(icon_map[icon_id])
        print(f'  ✓ {icon_id}: name="{name}", type_id={type_id}, count={count} — {desc_label}')
    else:
        print(f'  ✗ {icon_id}: 缺失 — {desc_label}')
        missing.append(icon_id)

print()
if missing:
    print(f'[2] 缺失 icon_id: {missing}')
else:
    print('[2] 所有 plan icon_id 均存在 ✓')

# ── 3. 检查 BuffIcon.webp ──
print()
print('[3] BuffIcon.webp 检查:')
img = Image.open(BUFF_WEBP)
print(f'  尺寸: {img.size}, 模式: {img.mode}')

arr = np.array(img)
if arr.shape[2] == 4:
    alpha = arr[:, :, 3]
    print(f'  Alpha 通道: 有')
    print(f'  非透明像素: {np.sum(alpha > 10)} / {alpha.size}')

    # 检测网格
    col_has = np.any(alpha > 10, axis=0)
    row_has = np.any(alpha > 10, axis=1)

    def find_ranges(mask):
        ranges = []
        in_range = False
        start = 0
        for i, v in enumerate(mask):
            if v and not in_range:
                start = i
                in_range = True
            elif not v and in_range:
                ranges.append((start, i))
                in_range = False
        if in_range:
            ranges.append((start, len(mask)))
        return ranges

    col_ranges = find_ranges(col_has)
    row_ranges = find_ranges(row_has)
    print(f'  列方向区间数: {len(col_ranges)}')
    print(f'  行方向区间数: {len(row_ranges)}')
    print(f'  列区间: {col_ranges[:30]}')
    print(f'  行区间: {row_ranges[:30]}')

    # 估算网格数
    grid_count = 0
    for r_start, r_end in row_ranges:
        for c_start, c_end in col_ranges:
            sub = alpha[r_start:r_end, c_start:c_end]
            if np.any(sub > 10):
                grid_count += 1
    print(f'  估算非透明网格单元数: {grid_count}')
else:
    print('  Alpha 通道: 无')

print()
print('[4] 检查完成')
