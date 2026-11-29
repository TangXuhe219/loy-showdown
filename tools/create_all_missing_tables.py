#!/usr/bin/env python3
"""自动从 migration_definitions.dart 提取所有 SQLite CREATE TABLE 语句，
对当前数据库中不存在的表执行创建。

彻底解决 adopt 模式遗留问题：
- 旧库创建时 baseline 还没有某些表（如 formation_templates / feedbacks / announcements 等）
- baseline 后来更新加入了这些表的定义
- 旧库首次接入迁移框架时 adopt 了 baseline，跳过了 baseline 的 CREATE TABLE
- 导致 baseline 中新增的表从未被创建，依赖这些表的增量 migration（ALTER TABLE）失败

实现思路：
1. 正则提取 migration_definitions.dart 中所有 CREATE TABLE IF NOT EXISTS <name> (...);
2. 用括号深度匹配提取完整语句（处理嵌套括号如 CHECK / FOREIGN KEY）
3. 排除 PostgreSQL 方言语句（含 BIGSERIAL/TIMESTAMPTZ/BOOLEAN/VARCHAR 等关键字）
4. 对当前数据库中不存在的表执行创建（IF NOT EXISTS 保证幂等）

同时提取紧跟的 CREATE INDEX IF NOT EXISTS 语句（baseline 索引也需要补建）。
"""
import re
import sqlite3
import sys

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\packages\battle_server\battle_server.db'
MIGRATION_DEFINITIONS = r'D:\VScodeWorkspace\loy_showdown\packages\battle_server\lib\src\persistence\migrations\definitions\migration_definitions.dart'

# PostgreSQL 特有关键字，用于区分方言（大写匹配）
PG_KEYWORDS = {'BIGSERIAL', 'TIMESTAMPTZ', 'BOOLEAN', 'VARCHAR', 'BIGINT', 'SERIAL', 'TEXT[]'}


def extract_create_table_statements(content):
    """从文件内容中提取所有 SQLite 方言的 CREATE TABLE IF NOT EXISTS 语句。

    返回 {table_name: full_sql_statement} 字典。
    同名表若 SQLite 和 PG 都有定义，只保留 SQLite 版本。
    """
    statements = {}
    pattern = re.compile(r'CREATE TABLE IF NOT EXISTS (\w+)')

    for match in pattern.finditer(content):
        table_name = match.group(1)
        # 排除非英文表名（注释中的中文会被 \w 匹配但不是合法表名）
        if not re.match(r'^[a-z_][a-z0-9_]*$', table_name):
            continue

        start = match.start()
        pos = match.end()

        # 找到第一个 '('
        while pos < len(content) and content[pos] != '(':
            pos += 1
        if pos >= len(content):
            continue

        # 括号深度匹配，提取完整 (...) 块
        pos += 1  # 跳过 '('
        depth = 1
        while pos < len(content) and depth > 0:
            ch = content[pos]
            if ch == '(':
                depth += 1
            elif ch == ')':
                depth -= 1
            pos += 1

        # 找到语句结束的 ';'
        while pos < len(content) and content[pos] != ';':
            pos += 1
        if pos < len(content):
            pos += 1  # 跳过 ';'

        statement = content[start:pos]

        # 排除 PostgreSQL 方言语句
        is_pg = any(kw in statement.upper() for kw in PG_KEYWORDS)
        if is_pg:
            continue

        # SQLite 版本优先（若已有则不覆盖）
        if table_name not in statements:
            statements[table_name] = statement

    return statements


def extract_create_index_for_tables(content, table_names):
    """提取指定表相关的 CREATE INDEX IF NOT EXISTS 语句。

    从文件中搜索紧跟在对应 CREATE TABLE 之后、到下一个 CREATE TABLE 之前的
    CREATE INDEX 语句。
    """
    result = {}
    pattern = re.compile(r'CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+)\s+ON (\w+)')

    for match in pattern.finditer(content):
        index_name = match.group(1)
        target_table = match.group(2)
        if target_table not in table_names:
            continue

        start = match.start()
        # 找到 ';'
        pos = match.end()
        while pos < len(content) and content[pos] != ';':
            pos += 1
        if pos < len(content):
            pos += 1

        statement = content[start:pos]
        # 排除 PG 方言（含特殊语法）
        if not any(kw in statement.upper() for kw in PG_KEYWORDS):
            result[index_name] = statement

    return result


def get_existing_tables(conn):
    cur = conn.cursor()
    cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
    return {r[0] for r in cur.fetchall()}


def main():
    with open(MIGRATION_DEFINITIONS, encoding='utf-8') as f:
        content = f.read()

    table_statements = extract_create_table_statements(content)
    print(f'从 migration_definitions.dart 提取到 {len(table_statements)} 个 SQLite CREATE TABLE 语句')

    conn = sqlite3.connect(DB_PATH)
    existing = get_existing_tables(conn)
    print(f'当前数据库已有 {len(existing)} 张表')

    missing_tables = set(table_statements.keys()) - existing
    print(f'\n=== 缺失的表 ({len(missing_tables)}) ===')
    for t in sorted(missing_tables):
        print(f'  [MISSING] {t}')

    if not missing_tables:
        print('\n无缺失的表，无需操作')
        conn.close()
        return

    # 创建缺失的表
    print(f'\n=== 开始创建 {len(missing_tables)} 张缺失的表 ===')
    created = 0
    failed = 0
    for table_name in sorted(missing_tables):
        sql = table_statements[table_name]
        print(f'\n[CREATE] {table_name}...')
        try:
            cur = conn.cursor()
            cur.executescript(sql)
            conn.commit()
            print(f'  [OK] {table_name} created')
            created += 1
        except Exception as e:
            print(f'  [FAIL] {table_name}: {e}')
            conn.rollback()
            failed += 1

    # 创建相关索引
    index_statements = extract_create_index_for_tables(content, missing_tables)
    if index_statements:
        print(f'\n=== 创建相关索引 ({len(index_statements)}) ===')
        for idx_name, sql in sorted(index_statements.items()):
            try:
                cur = conn.cursor()
                cur.executescript(sql)
                conn.commit()
                print(f'  [OK] {idx_name}')
            except Exception as e:
                print(f'  [SKIP] {idx_name}: {e}')
                conn.rollback()

    # 验证
    final_existing = get_existing_tables(conn)
    still_missing = missing_tables - final_existing
    print(f'\n=== 结果 ===')
    print(f'成功创建: {created} 张表')
    print(f'创建失败: {failed} 张表')
    if still_missing:
        print(f'仍然缺失: {sorted(still_missing)}')

    conn.close()


if __name__ == '__main__':
    main()
