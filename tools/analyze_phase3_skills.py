"""阶段3调研：列出各类复杂效果的具体技能和参数。

按效果类型分组输出技能列表，为阶段3子阶段规划提供数据基础。
"""
import re
import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'


def main():
    con = sqlite3.connect(DB_PATH)
    cur = con.cursor()

    # 取所有 has_effects=1 的攻击技能
    cur.execute("""
        SELECT name, description, is_combo, counter_type, transmission,
               has_burst, priority
        FROM skills
        WHERE category IN ('physical', 'magical') AND has_effects=1
        ORDER BY name
    """)
    rows = cur.fetchall()

    # 分类模式
    patterns = {
        '应对状态': re.compile(r'应对状态'),
        '击败触发': re.compile(r'若击败|击败敌方|击杀'),
        '迸发': re.compile(r'迸发'),
        '传动': re.compile(r'传动\d|位于\d号位'),
        '连击': re.compile(r'\d+连击|连击'),
        '中毒': re.compile(r'中毒'),
        '灼烧': re.compile(r'灼烧'),
        '冻结': re.compile(r'冻结'),
        '寄生': re.compile(r'寄生'),
        '吸血': re.compile(r'吸血'),
        '降物攻': re.compile(r'物攻(力)?(下降|降低|减少)|物攻-\d+'),
        '降魔攻': re.compile(r'魔攻(力)?(下降|降低|减少)|魔攻-\d+'),
        '降物防': re.compile(r'物防(御)?(下降|降低|减少)|物防-\d+'),
        '降魔防': re.compile(r'魔防(御)?(下降|降低|减少)|魔防-\d+'),
        '降速度': re.compile(r'速度(下降|降低|减少)|速度-\d+'),
        '升物攻': re.compile(r'物攻(力)?(\+|\s*提升|上升|增加)|物攻\+\d+'),
        '升魔攻': re.compile(r'魔攻(力)?(\+|\s*提升|上升|增加)|魔攻\+\d+'),
        '升物防': re.compile(r'物防(御)?(\+|\s*提升|上升|增加)'),
        '升魔防': re.compile(r'魔防(御)?(\+|\s*提升|上升|增加)'),
        '升速度': re.compile(r'速度(\+|\s*提升|上升|增加)'),
        '蓄力': re.compile(r'蓄力'),
        '回复能量': re.compile(r'回复\d能量|获得\d能量'),
        '回复生命': re.compile(r'回复\d+%生命|回复生命|恢复生命'),
        '条件威力': re.compile(r'若.*威力|当.*威力|时.*威力|生命.*时'),
        '永久威力': re.compile(r'永久.*威力|威力.*永久'),
        '永久能耗': re.compile(r'永久.*能耗|能耗.*永久'),
    }

    # 按主类别分组（每个技能可属于多个组，但按优先级归入第一个匹配的组）
    groups = {k: [] for k in ['应对状态', '击败触发', '迸发', '传动', '连击',
                              '中毒', '灼烧', '冻结', '寄生', '吸血',
                              '降物攻', '降魔攻', '降物防', '降魔防', '降速度',
                              '升物攻', '升魔攻', '升物防', '升魔防', '升速度',
                              '蓄力', '回复能量', '回复生命', '条件威力',
                              '永久威力', '永久能耗', '未分类']}

    for name, desc, is_combo, counter_type, transmission, has_burst, priority in rows:
        if not desc:
            continue
        # 按优先级归入第一个匹配的组
        assigned = False
        for label in ['应对状态', '击败触发', '迸发', '传动', '连击',
                       '中毒', '灼烧', '冻结', '寄生', '吸血',
                       '降物攻', '降魔攻', '降物防', '降魔防', '降速度',
                       '升物攻', '升魔攻', '升物防', '升魔防', '升速度',
                       '蓄力', '回复能量', '回复生命', '条件威力',
                       '永久威力', '永久能耗']:
            if patterns[label].search(desc):
                groups[label].append((name, desc, is_combo, counter_type,
                                      transmission, has_burst, priority))
                assigned = True
                break
        if not assigned:
            groups['未分类'].append((name, desc, is_combo, counter_type,
                                     transmission, has_burst, priority))

    # 输出各组
    print('=' * 80)
    print('阶段3效果分类汇总')
    print('=' * 80)
    for label, items in groups.items():
        if not items:
            continue
        print(f'\n【{label}】共 {len(items)} 个')
        print('-' * 60)
        for name, desc, is_combo, counter_type, transmission, has_burst, priority in items:
            flags = []
            if is_combo:
                flags.append('连击')
            if counter_type and counter_type != 'none':
                flags.append(f'应对:{counter_type}')
            if transmission:
                flags.append(f'传动:{transmission}')
            if has_burst:
                flags.append('迸发')
            if priority:
                flags.append(f'先手:{priority}')
            flag_str = f' [{", ".join(flags)}]' if flags else ''
            print(f'  - {name}{flag_str}')
            print(f'    描述: {desc}')

    con.close()


if __name__ == '__main__':
    main()
