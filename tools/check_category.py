"""[已弃用] 快速检查 skills 表的 category 字段取值分布。

⚠️ DEPRECATED (2026-07-21): 本脚本的功能已由 data_validator.py 的字段完整度面板覆盖。
   请使用: python tools/data_validator.py
"""
import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'

con = sqlite3.connect(DB_PATH)
cur = con.cursor()

# category 取值分布
cur.execute("SELECT category, COUNT(*) FROM skills GROUP BY category")
print('=== category 取值分布 ===')
for row in cur.fetchall():
    print(f'  {row[0]!r}: {row[1]}')

# 查看前10个技能的 name 和 category
cur.execute("SELECT name, category, description FROM skills LIMIT 10")
print('\n=== 前10个技能样本 ===')
for row in cur.fetchall():
    print(f'  {row[0]} | cat={row[1]!r} | desc={row[2][:50] if row[2] else None}')

# 检查 is_attack 字段（如果有）
cur.execute("PRAGMA table_info(skills)")
print('\n=== skills 表字段 ===')
for row in cur.fetchall():
    print(f'  {row[1]} ({row[2]})')

con.close()
