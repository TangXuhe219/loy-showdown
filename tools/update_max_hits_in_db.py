"""从已填充的 skills.csv 更新数据库 skills 表的 max_hits 字段。

背景：
- fill_max_hits.py 已将 48 个连击技能的 max_hits 填充到 skills.csv
- 本脚本只更新数据库 skills 表的 max_hits 字段，不触碰其他字段和其他表
- 比 import_csv_to_db.py 更精确：避免 pet_forms/pet_form_skills 等表的意外更新

安全性：
- 单事务，异常自动回滚
- 默认 --dry-run 仅预览，需 --apply 才实际写入
- 只 UPDATE max_hits 字段，其他字段不动
- 按 name (UNIQUE) 定位行

用法：
    python tools/update_max_hits_in_db.py              # 预览
    python tools/update_max_hits_in_db.py --apply      # 实际写入
"""
import argparse
import csv
import os
import sqlite3
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
SKILLS_CSV = PROJECT_ROOT / 'tools' / 'csv_export' / 'skills.csv'


def main():
    parser = argparse.ArgumentParser(description='更新数据库 skills 表的 max_hits 字段')
    parser.add_argument('--apply', action='store_true',
                        help='实际写入数据库（默认仅预览）')
    parser.add_argument('--db', type=str, default=str(DEFAULT_DB),
                        help=f'数据库路径（默认：{DEFAULT_DB}）')
    parser.add_argument('--csv', type=str, default=str(SKILLS_CSV),
                        help=f'skills.csv 路径（默认：{SKILLS_CSV}）')
    args = parser.parse_args()

    db_path = Path(args.db)
    csv_path = Path(args.csv)
    if not db_path.exists():
        raise SystemExit(f'找不到数据库：{db_path}')
    if not csv_path.exists():
        raise SystemExit(f'找不到 CSV：{csv_path}')

    # 读取 skills.csv 的 max_hits 字段
    updates = []  # [(name, new_max_hits, old_max_hits)]
    with csv_path.open('r', encoding='utf-8-sig', newline='') as f:
        first_line = f.readline()
        if not first_line.startswith('#'):
            f.seek(0)
        reader = csv.DictReader(f)
        for row in reader:
            name = (row.get('name') or '').strip()
            max_hits_str = (row.get('max_hits') or '').strip()
            if not name or not max_hits_str:
                continue
            try:
                new_max_hits = int(max_hits_str)
            except ValueError:
                continue
            updates.append((name, new_max_hits))

    print(f'从 CSV 读取 {len(updates)} 个有 max_hits 值的技能\n')

    # 连接数据库，查询当前 max_hits 对比
    conn = sqlite3.connect(str(db_path))
    conn.execute('PRAGMA foreign_keys = OFF')
    cur = conn.cursor()

    # 查询当前 max_hits
    cur.execute('SELECT name, max_hits FROM skills')
    current_map = {row[0]: row[1] for row in cur.fetchall()}

    # 计算实际需要更新的行（max_hits 值不同的）
    to_update = []  # [(name, new_max_hits, old_max_hits)]
    for name, new_max_hits in updates:
        old = current_map.get(name)
        if old != new_max_hits:
            to_update.append((name, new_max_hits, old))

    # 输出预览
    print(f'{"#":>3}  {"技能名":<10}  {"旧值":>6}  {"新值":>6}')
    print('-' * 40)
    for idx, (name, new, old) in enumerate(to_update, 1):
        old_str = str(old) if old is not None else 'NULL'
        print(f'{idx:>3}  {name:<10}  {old_str:>6}  {new:>6}')

    print(f'\n共 {len(to_update)} 行需要更新（{len(updates) - len(to_update)} 行已一致，跳过）')

    if not args.apply:
        print('\n[预览模式] 未实际修改数据库。使用 --apply 写入。')
        conn.close()
        return

    # 实际写入（单事务）
    try:
        cur.execute('BEGIN')
        for name, new_max_hits, _ in to_update:
            cur.execute(
                'UPDATE skills SET max_hits = ? WHERE name = ?',
                (new_max_hits, name),
            )
        conn.commit()
        print(f'\n已更新 {len(to_update)} 行 skills.max_hits，事务已提交。')
    except Exception as e:
        conn.rollback()
        print(f'\n[错误] 事务回滚：{e}')
        raise
    finally:
        conn.close()


if __name__ == '__main__':
    main()
