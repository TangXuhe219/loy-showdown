"""扫描所有攻击类技能中 power_value 异常的条目（虫蛊类脏数据排查）。"""
import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    print('── 攻击类技能 power_value 异常清单（physical/magical 且 IS NULL 或 <=0）──')
    cur.execute(
        "SELECT game_skill_id, name, category, power_type, power_value, "
        "description FROM skills "
        "WHERE category IN ('physical', 'magical') "
        "AND (power_value IS NULL OR power_value <= 0) "
        "ORDER BY name"
    )
    rows = cur.fetchall()
    if not rows:
        print('  （无异常条目）')
    for r in rows:
        desc = (r['description'] or '')[:100]
        print(f"  id={r['game_skill_id']} | name={r['name']} | "
              f"cat={r['category']} | ptype={r['power_type']!r} | "
              f"pval={r['power_value']!r}")
        print(f"    desc: {desc}")

    # 交叉验证：同名技能的其他版本是否有 power_value（像虫蛊那样）
    print('\n── 同名技能交叉验证（找参照值）──')
    for r in rows:
        cur.execute(
            "SELECT game_skill_id, name, category, power_type, power_value "
            "FROM skills WHERE name = ? AND game_skill_id != ? "
            "ORDER BY game_skill_id",
            (r['name'], r['game_skill_id'])
        )
        refs = cur.fetchall()
        if refs:
            print(f"\n  [{r['name']}] 异常 id={r['game_skill_id']} 的同名版本：")
            for ref in refs:
                print(f"    id={ref['game_skill_id']} | cat={ref['category']} | "
                      f"ptype={ref['power_type']!r} | pval={ref['power_value']!r}")
        else:
            print(f"\n  [{r['name']}] 无同名版本可参照（需人工确认正确值）")

    conn.close()


if __name__ == '__main__':
    main()
