#!/usr/bin/env python3
"""分析 skills.description 的效果描述模式。

导出所有技能的 description 到 CSV，并按 category 分类统计模式，
为后续结构化解析提供数据基础。

用法:
    python tools/analyze_skill_descriptions.py
"""

import csv
import re
import sqlite3
from collections import Counter
from pathlib import Path

DB_PATH = Path(__file__).parent.parent / '.dev_data' / 'loy_showdown.sqlite'
OUTPUT_CSV = Path(__file__).parent / 'skill_descriptions_analysis.csv'


def main():
    conn = sqlite3.connect(str(DB_PATH))
    cur = conn.cursor()

    # 导出所有技能数据
    cur.execute('''
        SELECT name, type, category, usage, cost_base, cost_turn_reduction,
               power_type, power_value, power_description, counter_type,
               counter_power_bonus, counter_hit_override, max_hits, priority,
               description, has_effects, has_burst, transmission,
               is_combo, is_interrupt, is_charge_skill
        FROM skills
        ORDER BY category, name
    ''')
    rows = cur.fetchall()

    # 写入 CSV
    headers = ['name', 'type', 'category', 'usage', 'cost_base',
               'cost_turn_reduction', 'power_type', 'power_value',
               'power_description', 'counter_type', 'counter_power_bonus',
               'counter_hit_override', 'max_hits', 'priority', 'description',
               'has_effects', 'has_burst', 'transmission', 'is_combo',
               'is_interrupt', 'is_charge_skill']

    with open(OUTPUT_CSV, 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow(headers)
        writer.writerows(rows)

    print(f'已导出 {len(rows)} 个技能到 {OUTPUT_CSV}')

    # 按 category 统计
    category_counts = Counter(row[2] for row in rows)
    print(f'\n=== 技能分类统计 ===')
    for cat, count in sorted(category_counts.items()):
        print(f'  {cat}: {count}')

    # 分析 description 模式
    print(f'\n=== 状态技能(status) description 模式分析 ===')
    status_skills = [r for r in rows if r[2] == 'status']
    analyze_status_patterns(status_skills)

    print(f'\n=== 防御技能(defense) description 模式分析 ===')
    defense_skills = [r for r in rows if r[2] == 'defense']
    analyze_defense_patterns(defense_skills)

    print(f'\n=== 物理技能(physical) description 模式分析 ===')
    physical_skills = [r for r in rows if r[2] == 'physical']
    analyze_attack_patterns(physical_skills)

    print(f'\n=== 魔法技能(magical) description 模式分析 ===')
    magical_skills = [r for r in rows if r[2] == 'magical']
    analyze_attack_patterns(magical_skills)

    conn.close()


def analyze_status_patterns(skills):
    """分析状态技能的 description 模式。"""
    patterns = Counter()
    for skill in skills:
        name, _, _, _, _, _, _, _, _, _, _, _, _, _, desc, _, _, _, _, _, _ = skill
        if not desc:
            patterns['(空描述)'] += 1
            continue

        # 分类模式
        if '回复' in desc and '能量' in desc:
            patterns['回复能量'] += 1
        if '回复' in desc and ('生命' in desc or 'HP' in desc):
            patterns['回复生命'] += 1
        if '获得' in desc and '物攻' in desc:
            patterns['增益-物攻'] += 1
        if '获得' in desc and '魔攻' in desc:
            patterns['增益-魔攻'] += 1
        if '获得' in desc and '双攻' in desc:
            patterns['增益-双攻'] += 1
        if '获得' in desc and ('物防' in desc or '防御' in desc):
            patterns['增益-物防'] += 1
        if '获得' in desc and ('魔防' in desc or '魔防' in desc):
            patterns['增益-魔防'] += 1
        if '获得' in desc and '双防' in desc:
            patterns['增益-双防'] += 1
        if '获得' in desc and '速度' in desc:
            patterns['增益-速度'] += 1
        if '获得' in desc and '吸血' in desc:
            patterns['增益-吸血'] += 1
        if '获得' in desc and '威力' in desc:
            patterns['增益-威力'] += 1
        if '敌方' in desc and '层' in desc:
            patterns['敌方-状态附加'] += 1
        if '寄生' in desc:
            patterns['状态-寄生'] += 1
        if '中毒' in desc:
            patterns['状态-中毒'] += 1
        if '烧伤' in desc:
            patterns['状态-烧伤'] += 1
        if '麻痹' in desc:
            patterns['状态-麻痹'] += 1
        if '印记' in desc:
            patterns['印记'] += 1
        if '脱离' in desc or '换' in desc:
            patterns['换人'] += 1
        if '威力' in desc and '+' in desc:
            patterns['威力加成'] += 1

    # 打印前20个状态技能的完整 description
    print(f'  总数: {len(skills)}')
    print(f'  前20个技能 description:')
    for skill in skills[:20]:
        name = skill[0]
        desc = skill[14] or '(空)'
        print(f'    {name}: {desc}')

    print(f'\n  模式统计:')
    for pattern, count in patterns.most_common():
        print(f'    {pattern}: {count}')


def analyze_defense_patterns(skills):
    """分析防御技能的 description 模式。"""
    print(f'  总数: {len(skills)}')
    print(f'  全部技能 description:')
    for skill in skills:
        name = skill[0]
        desc = skill[14] or '(空)'
        counter_type = skill[9] or 'none'
        print(f'    {name} (counter={counter_type}): {desc}')


def analyze_attack_patterns(skills):
    """分析攻击技能的 description 模式。"""
    patterns = Counter()
    no_effect_count = 0
    for skill in skills:
        name, _, _, _, _, _, _, _, _, _, _, _, _, _, desc, _, _, _, _, _, _ = skill
        if not desc:
            patterns['(空描述)'] += 1
            continue

        if '造成' in desc and '伤害' in desc and len(desc) < 20:
            no_effect_count += 1
        elif '连击' in desc or '连续' in desc:
            patterns['连击'] += 1
        elif '层' in desc and ('敌方' in desc or '对方' in desc):
            patterns['状态附加'] += 1
        elif '降' in desc or '减少' in desc or '降低' in desc:
            patterns['属性降低'] += 1
        elif '回复' in desc:
            patterns['回复'] += 1
        elif '印记' in desc:
            patterns['印记'] += 1
        elif '暴击' in desc:
            patterns['暴击'] += 1
        elif '先手' in desc or '先制' in desc:
            patterns['先手'] += 1
        elif '蓄力' in desc or '蓄能' in desc:
            patterns['蓄力'] += 1
        elif '威力' in desc and ('+' in desc or '增加' in desc):
            patterns['威力加成'] += 1
        elif '应对' in desc:
            patterns['应对'] += 1
        else:
            patterns['其他'] += 1

    print(f'  总数: {len(skills)}')
    print(f'  无特殊效果(仅造成伤害): {no_effect_count}')
    print(f'  有特殊效果: {len(skills) - no_effect_count}')
    print(f'  模式统计:')
    for pattern, count in patterns.most_common():
        print(f'    {pattern}: {count}')

    # 打印有特殊效果的技能
    print(f'  有特殊效果的技能示例:')
    for skill in skills:
        desc = skill[14] or ''
        if desc and not ('造成' in desc and '伤害' in desc and len(desc) < 20):
            name = skill[0]
            print(f'    {name}: {desc[:80]}')


if __name__ == '__main__':
    main()
