#!/usr/bin/env python3
"""从 skills.description 解析并填充结构化字段。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
重命名说明（2026-07-26 v51）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
本脚本原名为 `parse_skill_effects.py`，因 v51 新增"多效果容器技能"机制
（拆分"折射"等容器技能描述到 skill_effects 表）需要新建同名脚本
（与 `parse_trait_effects.py` 命名对称），故将本遗留脚本重命名为
`parse_skill_structured_fields.py` 以更准确反映其用途——解析
has_effects/has_burst/is_combo 等"结构化字段"，而非拆分多效果条目。

新脚本 `parse_skill_effects.py` 负责：
  - 读取 is_effect_container=1 的技能描述
  - 按分号/换行拆分为独立效果条目
  - 自动分类 effect_types
  - 写入 skill_effects 表

解析规则：
  - has_effects: 非纯"造成伤害"的描述 → 1
  - has_burst: 含"迸发" → 1
  - is_combo: 含"N连击"或"连击"（排除"连击数±N"效果描述） → 1
  - is_charge_skill: 含"蓄力"（排除"无需蓄力"、"蓄力状态下使用"） → 1
  - is_interrupt: 含"打断" → 1
  - counter_type: "应对攻击"→counterAttack, "应对状态"→counterStatus, "应对防御"→counterDefense
  - max_hits: "N连击" → N
  - transmission: "传动N" → N
  - priority: "先手+N" → N（排除"获得先手+N"效果描述）, "迅捷" → 1（排除"迅捷技能"）

安全约束：
  - 不修改 name 字段（唯一标识）
  - 单事务执行，异常回滚
  - --dry-run 模式仅预览不写入
  - --apply 实际写入数据库（需先备份）

用法:
    python tools/parse_skill_structured_fields.py              # 预览模式
    python tools/parse_skill_structured_fields.py --dry-run    # 预览模式（同上）
    python tools/parse_skill_structured_fields.py --apply      # 实际写入
"""

import argparse
import re
import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).parent.parent / '.dev_data' / 'loy_showdown.sqlite'


def parse_skill(desc: str, category: str) -> dict:
    """解析技能 description，返回结构化字段字典。

    参数:
        desc: 技能描述文本
        category: 技能分类（physical/magical/status/defense）

    返回:
        dict: {has_effects, has_burst, is_combo, is_charge_skill,
               is_interrupt, counter_type, max_hits, transmission, priority}
    """
    if not desc:
        desc = ''

    result = {
        'has_effects': 0,
        'has_burst': 0,
        'is_combo': 0,
        'is_charge_skill': 0,
        'is_interrupt': 0,
        'counter_type': 'none',
        'max_hits': None,
        'transmission': 0,
        'priority': 0,
    }

    # ── 1. 布尔标记 ──────────────────────────────

    # 迸发
    if '迸发' in desc:
        result['has_burst'] = 1

    # 连击：仅匹配"N连击"（技能本身连击次数），不匹配"连击数±N"（效果描述）
    # "连击数" 是 buff/debuff 效果（如"连击数+2"），非连击技能标记
    if re.search(r'\d+连击', desc) or re.search(r'连击(?!数)', desc):
        result['is_combo'] = 1

    # 蓄力：排除"无需蓄力"、"蓄力状态下使用"等非蓄力技能描述
    # 真正的蓄力技能描述格式："蓄力，..." 或 "蓄力1回合后..."
    if '蓄力' in desc and '无需蓄力' not in desc and '蓄力状态下' not in desc:
        result['is_charge_skill'] = 1

    # 打断
    if '打断' in desc:
        result['is_interrupt'] = 1

    # ── 2. 应对类型 ──────────────────────────────
    # 优先级：counterAttack > counterStatus > counterDefense
    # 一个技能可能同时有"应对攻击"和"应对状态"，取第一个出现的
    if '应对攻击' in desc:
        result['counter_type'] = 'counterAttack'
    elif '应对状态' in desc:
        result['counter_type'] = 'counterStatus'
    elif '应对防御' in desc:
        result['counter_type'] = 'counterDefense'

    # ── 3. 数值字段 ──────────────────────────────

    # 连击数：匹配 "N连击"
    combo_match = re.search(r'(\d+)连击', desc)
    if combo_match:
        result['max_hits'] = int(combo_match.group(1))
        result['is_combo'] = 1

    # 传动：匹配 "传动N"
    trans_match = re.search(r'传动(\d+)', desc)
    if trans_match:
        result['transmission'] = int(trans_match.group(1))

    # 先手/先制：匹配 "先手+N" 或 "迅捷"
    # 排除效果描述：
    # - "获得先手+N"（如"下一次行动获得先手+1"）是应对效果，非本技能属性
    # - "迅捷技能"（如"释放自己释放过的迅捷技能"）指之前用过的技能，非本技能迅捷
    priority_match = re.search(r'先手\+(\d+)', desc)
    if priority_match and '获得先手' not in desc:
        result['priority'] = int(priority_match.group(1))
    elif re.search(r'迅捷(?!技能)', desc):
        result['priority'] = 1

    # ── 4. has_effects 判定 ──────────────────────
    # 状态技能和防御技能始终有特殊效果
    if category in ('status', 'defense'):
        result['has_effects'] = 1
    else:
        # 攻击技能：判断是否有非纯伤害描述
        result['has_effects'] = _has_attack_effect(desc)

    return result


def _has_attack_effect(desc: str) -> int:
    """判断攻击技能是否有特殊效果。

    纯伤害描述判定：
    - 空描述
    - "对敌方精灵造成物理伤害"
    - "对敌方精灵造成魔法伤害"
    - 仅"造成物伤"或"造成魔伤"（无后续效果）

    判定逻辑：去掉纯伤害前缀后，如果还有实质内容，则 has_effects=1。
    """
    if not desc:
        return 0

    text = desc.strip()

    # 去掉纯伤害前缀
    pure_damage_patterns = [
        r'^对敌方精灵造成物理伤害。?$',
        r'^对敌方精灵造成魔法伤害。?$',
        r'^造成物伤。?$',
        r'^造成魔伤。?$',
        r'^造成物理伤害。?$',
        r'^造成魔法伤害。?$',
        r'^造成高额物伤。?$',
        r'^造成高额魔伤。?$',
        r'^造成大量物伤。?$',
    ]

    for pattern in pure_damage_patterns:
        if re.match(pattern, text):
            return 0

    # 如果描述不只是纯伤害，则有特殊效果
    return 1


def _print_field_details(updates: list, fields: list):
    """打印指定字段的完整变更列表（便于人工校验少量变更字段）。

    参数:
        updates: [(skill_id, name, category, desc, changes), ...]
        fields: 需要打印的字段名列表
    """
    for field in fields:
        # 收集该字段有变更的所有技能
        field_changes = []
        for skill_id, name, category, desc, changes in updates:
            if field in changes:
                field_changes.append((name, category, changes[field], desc or ''))

        if not field_changes:
            continue

        print(f'\n=== {field} 完整变更列表（{len(field_changes)} 个）===')
        for name, category, value, desc in field_changes:
            desc_preview = desc[:80]
            print(f'  [{category}] {name}: {field}={value}')
            print(f'    desc: {desc_preview}')


def main():
    parser = argparse.ArgumentParser(
        description='从 skills.description 解析结构化字段')
    parser.add_argument('--apply', action='store_true',
                        help='实际写入数据库（默认仅预览）')
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式（默认）')
    args = parser.parse_args()

    conn = sqlite3.connect(str(DB_PATH))
    cur = conn.cursor()

    # 读取所有技能
    cur.execute('''
        SELECT id, name, category, description, has_effects, has_burst,
               is_combo, is_charge_skill, is_interrupt, counter_type,
               max_hits, transmission, priority
        FROM skills
        ORDER BY category, name
    ''')
    rows = cur.fetchall()

    updates = []
    stats = {
        'total': 0,
        'has_effects': 0,
        'has_burst': 0,
        'is_combo': 0,
        'is_charge_skill': 0,
        'is_interrupt': 0,
        'counter_type': 0,
        'max_hits': 0,
        'transmission': 0,
        'priority': 0,
    }

    for row in rows:
        skill_id, name, category, desc, old_has_effects, old_has_burst, \
            old_is_combo, old_is_charge, old_is_interrupt, old_counter, \
            old_max_hits, old_trans, old_priority = row

        parsed = parse_skill(desc or '', category)

        # 只记录有变化的字段
        changes = {}
        if parsed['has_effects'] != old_has_effects:
            changes['has_effects'] = parsed['has_effects']
            stats['has_effects'] += 1
        if parsed['has_burst'] != old_has_burst:
            changes['has_burst'] = parsed['has_burst']
            stats['has_burst'] += 1
        if parsed['is_combo'] != old_is_combo:
            changes['is_combo'] = parsed['is_combo']
            stats['is_combo'] += 1
        if parsed['is_charge_skill'] != old_is_charge:
            changes['is_charge_skill'] = parsed['is_charge_skill']
            stats['is_charge_skill'] += 1
        if parsed['is_interrupt'] != old_is_interrupt:
            changes['is_interrupt'] = parsed['is_interrupt']
            stats['is_interrupt'] += 1
        if parsed['counter_type'] != old_counter:
            changes['counter_type'] = parsed['counter_type']
            stats['counter_type'] += 1
        if parsed['max_hits'] != old_max_hits:
            changes['max_hits'] = parsed['max_hits']
            stats['max_hits'] += 1
        if parsed['transmission'] != old_trans:
            changes['transmission'] = parsed['transmission']
            stats['transmission'] += 1
        if parsed['priority'] != old_priority:
            changes['priority'] = parsed['priority']
            stats['priority'] += 1

        if changes:
            stats['total'] += 1
            updates.append((skill_id, name, category, desc, changes))

    # 打印预览
    print(f'=== 解析结果预览 ===')
    print(f'总技能数: {len(rows)}')
    print(f'需要更新的技能数: {stats["total"]}')
    print(f'\n字段变更统计:')
    for field, count in stats.items():
        if field != 'total' and count > 0:
            print(f'  {field}: {count} 个技能变更')

    # 打印变更详情（前50个）
    print(f'\n=== 变更详情（前50个）===')
    for skill_id, name, category, desc, changes in updates[:50]:
        change_str = ', '.join(f'{k}={v}' for k, v in changes.items())
        desc_preview = (desc or '')[:50]
        print(f'  [{category}] {name}: {change_str}')
        print(f'    desc: {desc_preview}')

    if len(updates) > 50:
        print(f'  ... 还有 {len(updates) - 50} 个变更未显示')

    # 打印少量变更字段的完整列表（便于人工校验）
    _print_field_details(updates, ['is_combo', 'is_charge_skill', 'has_burst',
                                    'is_interrupt', 'transmission', 'priority'])

    # 实际写入
    if args.apply:
        print(f'\n=== 写入数据库 ===')
        try:
            cur.execute('BEGIN TRANSACTION')

            for skill_id, name, category, desc, changes in updates:
                set_clauses = ', '.join(f'{k} = ?' for k in changes.keys())
                values = list(changes.values()) + [skill_id]
                cur.execute(
                    f'UPDATE skills SET {set_clauses} WHERE id = ?', values)

            conn.commit()
            print(f'成功更新 {len(updates)} 个技能')
        except Exception as e:
            conn.rollback()
            print(f'写入失败，已回滚: {e}')
            raise
    else:
        print(f'\n（预览模式，未写入数据库。使用 --apply 实际写入）')

    conn.close()


if __name__ == '__main__':
    main()
