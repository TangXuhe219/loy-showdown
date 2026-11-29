"""阶段3.4调研：检查41个应对状态技能的counterType字段状态。

只有 counterType != none 的技能才能被引擎判定为应对成功。
若字段为 none，需要先确认是否应填充。
"""
import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'


def main():
    con = sqlite3.connect(DB_PATH)
    cur = con.cursor()

    # 查询所有描述含"应对状态"的攻击技能
    cur.execute("""
        SELECT name, description, counter_type, category, is_combo, transmission
        FROM skills
        WHERE category IN ('physical', 'magical')
          AND description LIKE '%应对状态%'
        ORDER BY name
    """)
    rows = cur.fetchall()

    print(f'描述含"应对状态"的攻击技能: {len(rows)} 个')
    print('=' * 80)

    # 按 counter_type 分组
    none_counter = []
    has_counter = []
    for name, desc, counter_type, category, is_combo, transmission in rows:
        if counter_type == 'none' or not counter_type:
            none_counter.append((name, desc, category, is_combo, transmission))
        else:
            has_counter.append((name, desc, counter_type, category, is_combo, transmission))

    print(f'\n【counterType=none（未标记应对能力）】共 {len(none_counter)} 个')
    print('-' * 60)
    for name, desc, category, is_combo, transmission in none_counter:
        print(f'  - {name} [{category}]')
        print(f'    描述: {desc}')

    print(f'\n【counterType!=none（已标记应对能力）】共 {len(has_counter)} 个')
    print('-' * 60)
    for name, desc, counter_type, category, is_combo, transmission in has_counter:
        flags = []
        if is_combo:
            flags.append('连击')
        if transmission:
            flags.append(f'传动:{transmission}')
        flag_str = f' [{", ".join(flags)}]' if flags else ''
        print(f'  - {name} [应对:{counter_type}]{flag_str}')
        print(f'    描述: {desc}')

    # 查看所有 counter_type 取值分布
    print('\n=== 全表 counter_type 取值分布 ===')
    cur.execute("""
        SELECT counter_type, COUNT(*) as cnt
        FROM skills
        WHERE category IN ('physical', 'magical')
        GROUP BY counter_type
        ORDER BY cnt DESC
    """)
    for ct, cnt in cur.fetchall():
        print(f'  {ct}: {cnt}')

    con.close()


if __name__ == '__main__':
    main()
