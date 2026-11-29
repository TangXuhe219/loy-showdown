#!/usr/bin/env python3
"""临时诊断脚本：检查服务端数据库 schema 和迁移版本。

排查"战斗助手白名单不生效"问题：
1. 列出所有表
2. 查看 schema_migrations 版本
3. 查看 accounts 表 schema（确认是否缺少 is_tester 列）
4. 查看 feature_flags 表是否存在及内容
"""
import sqlite3
import sys

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\packages\battle_server\battle_server.db'

def main():
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    # 1. 列出所有表
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    tables = [r[0] for r in cur.fetchall()]
    print('=== Tables ===')
    for t in tables:
        print(f'  {t}')

    # 2. 查看 schema_migrations 版本
    if 'schema_migrations' in tables:
        cur.execute('SELECT * FROM schema_migrations')
        rows = cur.fetchall()
        print('\n=== schema_migrations ===')
        # 获取列名
        col_names = [desc[0] for desc in cur.description]
        print(f'  columns: {col_names}')
        for r in rows:
            print(f'  {r}')
    else:
        print('\n=== schema_migrations === NOT FOUND')

    # 3. 查看 accounts 表 schema
    print('\n=== accounts table schema ===')
    cur.execute('PRAGMA table_info(accounts)')
    for r in cur.fetchall():
        print(f'  col={r[1]} type={r[2]} notnull={r[3]} default={r[4]}')

    # 4. 检查 is_tester 是否存在
    cur.execute('PRAGMA table_info(accounts)')
    cols = [r[1] for r in cur.fetchall()]
    print(f'\n=== is_tester column exists? {"is_tester" in cols} ===')

    # 5. 查看 feature_flags 表
    if 'feature_flags' in tables:
        print('\n=== feature_flags table ===')
        cur.execute('PRAGMA table_info(feature_flags)')
        for r in cur.fetchall():
            print(f'  col={r[1]} type={r[2]}')
        cur.execute('SELECT * FROM feature_flags')
        rows = cur.fetchall()
        col_names = [desc[0] for desc in cur.description]
        print(f'  columns: {col_names}')
        for r in rows:
            print(f'  {r}')
    else:
        print('\n=== feature_flags table === NOT FOUND')

    # 6. 查看所有账号（脱敏）
    if 'is_tester' in cols:
        cur.execute('SELECT id, username, is_tester, role FROM accounts ORDER BY created_at DESC')
        rows = cur.fetchall()
        print('\n=== accounts (id, username, is_tester, role) ===')
        for r in rows:
            print(f'  id={r[0][:8]}... username={r[1]} is_tester={r[2]} role={r[3]}')
    else:
        cur.execute('SELECT id, username, role FROM accounts ORDER BY created_at DESC')
        rows = cur.fetchall()
        print('\n=== accounts (id, username, role) — is_tester column missing ===')
        for r in rows:
            print(f'  id={r[0][:8]}... username={r[1]} role={r[2]}')

    conn.close()

if __name__ == '__main__':
    main()
