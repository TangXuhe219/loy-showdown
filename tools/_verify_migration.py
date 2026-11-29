"""验证迁移结果（一次性验证脚本）。"""
import sqlite3
from pathlib import Path

SEED_DB = Path(r'd:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite')

conn = sqlite3.connect(SEED_DB)
cur = conn.cursor()

print('=' * 60)
print('1. 验证 custom 术语的 official_desc_id 分配（应为 9001-9027）')
print('=' * 60)
cur.execute(
    "SELECT uid, term, official_desc_id, display_group "
    "FROM term_glossaries WHERE source='custom' ORDER BY official_desc_id"
)
rows = cur.fetchall()
print(f'共 {len(rows)} 条 custom 术语')
for row in rows:
    print(f'  {row[2]}: {row[0]} ({row[1]}) [{row[3]}]')

print()
print('=' * 60)
print('2. 验证 description 中是否还有 <term_uid> 残留')
print('=' * 60)
cur.execute(
    "SELECT uid, term FROM term_glossaries "
    "WHERE source='custom' AND description LIKE '%<term_uid=%'"
)
remaining = cur.fetchall()
print(f'仍含 <term_uid> 标记的条目数: {len(remaining)}')
for r in remaining:
    print(f'  {r[0]} ({r[1]})')

print()
print('=' * 60)
print('3. 抽样验证 description 中的 <desc_id=9xxx> 标记')
print('=' * 60)
cur.execute(
    "SELECT uid, term, description FROM term_glossaries "
    "WHERE source='custom' AND description LIKE '%<desc_id=9%>' LIMIT 3"
)
for r in cur.fetchall():
    print(f'\n  {r[0]} ({r[1]}):')
    print(f'    {r[2]}')

print()
print('=' * 60)
print('4. 验证 official 术语未被影响')
print('=' * 60)
cur.execute(
    "SELECT COUNT(*), MIN(official_desc_id), MAX(official_desc_id) "
    "FROM term_glossaries WHERE source='official'"
)
row = cur.fetchone()
print(f'  official 术语: {row[0]} 条, desc_id 范围 {row[1]}-{row[2]}')

print()
print('=' * 60)
print('5. 验证 desc_id 唯一性（不应有冲突）')
print('=' * 60)
cur.execute(
    "SELECT official_desc_id, COUNT(*) as cnt, "
    "GROUP_CONCAT(uid || ':' || source) as uids "
    "FROM term_glossaries WHERE official_desc_id IS NOT NULL "
    "GROUP BY official_desc_id HAVING cnt > 1"
)
conflicts = cur.fetchall()
if conflicts:
    print(f'  发现 {len(conflicts)} 处 desc_id 冲突:')
    for c in conflicts:
        print(f'    desc_id={c[0]}: {c[2]}')
else:
    print('  ✓ 无 desc_id 冲突')

conn.close()
