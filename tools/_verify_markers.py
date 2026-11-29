"""验证名词标记写入结果。"""
import sqlite3
from pathlib import Path

SEED_DB = Path(r'd:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite')

conn = sqlite3.connect(SEED_DB)
cur = conn.cursor()

print('=' * 60)
print('验证写入结果')
print('=' * 60)

for table, desc_field, pk_field in [
    ('traits', 'description', 'trait_uid'),
    ('skills', 'description', 'skill_uid'),
    ('trait_effects', 'effect_text', 'id'),
]:
    cur.execute(
        f"SELECT COUNT(*) FROM {table} "
        f"WHERE {desc_field} LIKE '%<desc_id=%'"
    )
    marked = cur.fetchone()[0]
    cur.execute(f"SELECT COUNT(*) FROM {table} WHERE {desc_field} != ''")
    total = cur.fetchone()[0]
    print(f'\n[{table}]')
    print(f'  总描述: {total}')
    print(f'  含 <desc_id> 标记: {marked} ({marked*100//max(total,1)}%)')

print()
print('=' * 60)
print('抽样查看更新后的描述（前 5 条）')
print('=' * 60)

# traits 抽样
print('\n[traits 抽样]')
cur.execute(
    "SELECT trait_name, description FROM traits "
    "WHERE description LIKE '%<desc_id=%' LIMIT 5"
)
for name, desc in cur.fetchall():
    print(f'\n  {name}:')
    print(f'    {desc[:200]}')

# skills 抽样
print()
print('\n[skills 抽样]')
cur.execute(
    "SELECT name, description FROM skills "
    "WHERE description LIKE '%<desc_id=%' LIMIT 5"
)
for name, desc in cur.fetchall():
    print(f'\n  {name}:')
    print(f'    {desc[:200]}')

# trait_effects 抽样
print()
print('\n[trait_effects 抽样]')
cur.execute(
    "SELECT effect_label, effect_text FROM trait_effects "
    "WHERE effect_text LIKE '%<desc_id=%' LIMIT 5"
)
for label, text in cur.fetchall():
    print(f'\n  {label}:')
    print(f'    {text[:200]}')

conn.close()
