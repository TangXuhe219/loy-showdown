#!/usr/bin/env python3
"""对比 baseline 定义的全部表名与当前数据库已有的表名，找出缺失的表。

排查 adopt 模式遗留问题：旧库 adopt baseline 后，baseline 后续新增的表
（formation_templates / feedbacks / announcements 等）从未被 CREATE TABLE，
导致依赖这些表的增量 migration（如 migration 8 / 15）ALTER TABLE 失败。

本脚本仅诊断，不修改数据库。找出缺失表后，由 create_missing_tables.py 统一创建。
"""
import re
import sqlite3

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\packages\battle_server\battle_server.db'
MIGRATION_DEFINITIONS = r'D:\VScodeWorkspace\loy_showdown\packages\battle_server\lib\src\persistence\migrations\definitions\migration_definitions.dart'


def extract_baseline_table_names():
    """从 migration_definitions.dart 提取所有 CREATE TABLE IF NOT EXISTS 的表名。"""
    with open(MIGRATION_DEFINITIONS, encoding='utf-8') as f:
        content = f.read()
    pattern = r'CREATE TABLE IF NOT EXISTS (\w+)'
    return set(re.findall(pattern, content))


def get_existing_tables():
    """查询当前数据库已有的表名。"""
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    tables = {r[0] for r in cur.fetchall()}
    conn.close()
    return tables


def main():
    baseline_tables = extract_baseline_table_names()
    existing_tables = get_existing_tables()

    missing = baseline_tables - existing_tables
    extra = existing_tables - baseline_tables

    print(f'Baseline 定义的表 ({len(baseline_tables)}):')
    for t in sorted(baseline_tables):
        print(f'  {t}')

    print(f'\n当前数据库已有的表 ({len(existing_tables)}):')
    for t in sorted(existing_tables):
        print(f'  {t}')

    print(f'\n=== 缺失的表（baseline 有但数据库没有）({len(missing)}) ===')
    for t in sorted(missing):
        print(f'  [MISSING] {t}')

    if extra:
        print(f'\n=== 多余的表（数据库有但 baseline 没定义，可能是 sqlite_sequence 等）({len(extra)}) ===')
        for t in sorted(extra):
            print(f'  [EXTRA] {t}')


if __name__ == '__main__':
    main()
