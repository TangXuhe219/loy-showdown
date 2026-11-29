#!/usr/bin/env python3
"""手动创建 baseline 中缺失的表（adopt 模式跳过了 CREATE TABLE）。

排查发现：旧数据库（2026-07-17）创建时 baseline 还没有 formation_templates 等表，
后来 baseline 更新了，但 adopt 模式跳过了 baseline 的 CREATE TABLE，
导致新表不存在，migration 8 的 ALTER TABLE formation_templates 失败。

本脚本从 migration_definitions.dart 的 baseline 部分提取 CREATE TABLE 语句，
对当前数据库中不存在的表执行创建（IF NOT EXISTS 自动跳过已存在的表）。
"""
import sqlite3
import re

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\packages\battle_server\battle_server.db'

# formation_templates 的 CREATE TABLE 语句（从 baseline migration 复制）
# 这是 migration 8 失败的直接原因
MISSING_TABLES_SQL = {
    'formation_templates': '''
CREATE TABLE IF NOT EXISTS formation_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  formation_template_uid TEXT NOT NULL UNIQUE,
  form_uids_key TEXT NOT NULL,
  pack_family_id TEXT NOT NULL,
  pack_version TEXT NOT NULL,
  team_snapshot_json TEXT NOT NULL,
  strategic_profile_json TEXT NOT NULL,
  contributor_account_id TEXT,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_formation_templates_form_key
  ON formation_templates(form_uids_key, pack_family_id);
''',
}

def main():
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    # 获取当前所有表
    cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
    existing_tables = {r[0] for r in cur.fetchall()}
    print(f'Current tables ({len(existing_tables)}): {sorted(existing_tables)}')
    print()

    # 创建缺失的表
    for table_name, sql in MISSING_TABLES_SQL.items():
        if table_name in existing_tables:
            print(f'[SKIP] {table_name} already exists')
            continue
        print(f'[CREATE] {table_name}...')
        try:
            cur.executescript(sql)
            conn.commit()
            print(f'  [OK] {table_name} created successfully')
        except Exception as e:
            print(f'  [FAIL] {table_name}: {e}')
            conn.rollback()

    # 验证
    cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
    final_tables = {r[0] for r in cur.fetchall()}
    print(f'\nFinal tables ({len(final_tables)}): {sorted(final_tables)}')

    # 检查 formation_templates 是否存在
    print(f'\nformation_templates exists: {"formation_templates" in final_tables}')

    conn.close()

if __name__ == '__main__':
    main()
