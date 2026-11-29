"""检查精灵形态数据：isPrimaryForm 分布 + 首领形态 formName 格式。

用于确认 v49 形态展示优化的数据基础：
1. 多形态精灵的 isPrimaryForm 分布（确认只有一个 true）
2. 首领形态的 formName 格式（确认如何拼接完整名字）
3. 首领形态的 formType 值
"""
import sqlite3
from pathlib import Path

DB = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'
conn = sqlite3.connect(DB)
cur = conn.cursor()

print('=== 1. 多形态精灵示例（forms 数量 > 1）===')
cur.execute("""
    SELECT pokedex_no, pet_name, form_name, form_type, is_primary_form,
           evolution_stage
    FROM pet_forms
    WHERE obtainable = 1
      AND pokedex_no IN (
        SELECT pokedex_no FROM pet_forms
        WHERE obtainable = 1
        GROUP BY pokedex_no HAVING COUNT(*) > 2
      )
    ORDER BY pokedex_no, form_type, is_primary_form DESC
    LIMIT 30
""")
for r in cur.fetchall():
    print(f'  pokedex={r[0]} | {r[1]} | formName={r[2]!r} | type={r[3]} | primary={r[4]} | stage={r[5]}')

print()
print('=== 2. 首领形态示例（form_type 包含 leader）===')
cur.execute("""
    SELECT pokedex_no, pet_name, form_name, form_type, is_primary_form,
           evolution_stage
    FROM pet_forms
    WHERE obtainable = 1
      AND form_type LIKE '%leader%'
    ORDER BY pokedex_no
    LIMIT 20
""")
for r in cur.fetchall():
    print(f'  pokedex={r[0]} | {r[1]} | formName={r[2]!r} | type={r[3]} | primary={r[4]} | stage={r[5]}')

print()
print('=== 3. 首领形态 formName 统计 ===')
cur.execute("""
    SELECT form_name, COUNT(*) as cnt
    FROM pet_forms
    WHERE obtainable = 1 AND form_type LIKE '%leader%'
    GROUP BY form_name
    ORDER BY cnt DESC
    LIMIT 15
""")
for r in cur.fetchall():
    print(f'  formName={r[0]!r} | 出现次数={r[1]}')

print()
print('=== 4. 多形态精灵家族（含 variant 形态）===')
cur.execute("""
    SELECT pokedex_no, pet_name, form_name, form_type, is_primary_form
    FROM pet_forms
    WHERE obtainable = 1 AND form_type = 'variant'
    ORDER BY pokedex_no
    LIMIT 15
""")
for r in cur.fetchall():
    print(f'  pokedex={r[0]} | {r[1]} | formName={r[2]!r} | type={r[3]} | primary={r[4]}')

conn.close()
