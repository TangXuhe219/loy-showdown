"""阶段2目标技能清单：查询所有需要实现效果的攻击技能完整描述。

筛选条件：
- 异常状态附加（中毒/灼烧/冻结/寄生）
- 吸血
- 能力等级变化（升/降 物攻/魔攻/物防/魔防/速度/双攻/双防）
"""
import re
import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'


def main():
    con = sqlite3.connect(DB_PATH)
    cur = con.cursor()

    cur.execute("""
        SELECT name, description FROM skills
        WHERE category IN ('physical', 'magical') AND has_effects=1
        ORDER BY name
    """)
    rows = cur.fetchall()

    # 阶段2目标效果的正则模式
    status_patterns = {
        '中毒': re.compile(r'敌方.*?中毒|使.*?中毒|获得.*?中毒|附加.*?中毒'),
        '灼烧': re.compile(r'敌方.*?灼烧|使.*?灼烧|获得.*?灼烧|附加.*?灼烧'),
        '冻结': re.compile(r'敌方.*?冻结|使.*?冻结|获得.*?冻结|附加.*?冻结'),
        '寄生': re.compile(r'敌方.*?寄生|使.*?寄生|获得.*?寄生|附加.*?寄生'),
    }
    lifesteal_patterns = {
        '吸血': re.compile(r'吸血(\d+)%|吸血\d+%'),
    }
    stat_patterns = {
        '升物攻': re.compile(r'(自己|己方|敌方)?获得?物攻\+(\d+)%'),
        '降物攻': re.compile(r'(自己|己方|敌方)?获得?物攻-(\d+)%'),
        '升魔攻': re.compile(r'(自己|己方|敌方)?获得?魔攻\+(\d+)%'),
        '降魔攻': re.compile(r'(自己|己方|敌方)?获得?魔攻-(\d+)%'),
        '升物防': re.compile(r'(自己|己方|敌方)?获得?物防\+(\d+)%'),
        '降物防': re.compile(r'(自己|己方|敌方)?获得?物防-(\d+)%'),
        '升魔防': re.compile(r'(自己|己方|敌方)?获得?魔防\+(\d+)%'),
        '降魔防': re.compile(r'(自己|己方|敌方)?获得?魔防-(\d+)%'),
        '升速度': re.compile(r'(自己|己方|敌方)?获得?速度\+(\d+)'),
        '降速度': re.compile(r'(自己|己方|敌方)?获得?速度-(\d+)'),
    }

    print('=== 异常状态附加技能 ===')
    for name, desc in rows:
        if not desc:
            continue
        for label, pat in status_patterns.items():
            if pat.search(desc):
                # 提取层数
                stack_match = re.search(r'(\d+)层' + label, desc)
                stacks = stack_match.group(1) if stack_match else '?'
                print(f'  [{label} {stacks}层] {name}: {desc}')

    print('\n=== 吸血技能 ===')
    for name, desc in rows:
        if not desc:
            continue
        for label, pat in lifesteal_patterns.items():
            if pat.search(desc):
                rate_match = re.search(r'吸血(\d+)%', desc)
                rate = rate_match.group(1) if rate_match else '?'
                print(f'  [吸血{rate}%] {name}: {desc}')

    print('\n=== 能力等级变化技能 ===')
    for name, desc in rows:
        if not desc:
            continue
        for label, pat in stat_patterns.items():
            m = pat.search(desc)
            if m:
                target = m.group(1) or '自己'
                value = m.group(2)
                print(f'  [{label} {value} 目标={target}] {name}: {desc}')

    con.close()


if __name__ == '__main__':
    main()
