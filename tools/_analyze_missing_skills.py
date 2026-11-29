"""分析 SkillIconIndex 与 moves.json 的差异，找出所有"新技能"，
并验证本地数据库是否已有这些技能。
"""
import json
import sqlite3
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'data'
DB_PATH = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'

# ── SkillIconIndex 中 7 开头但 moves.json 缺失的 ID ──
with open(DATA_DIR / 'SkillIconIndex.json', encoding='utf-8') as f:
    skill_icons = json.load(f)
with open(DATA_DIR / 'moves.json', encoding='utf-8') as f:
    moves = json.load(f)

move_ids = set(mv.get('id') for mv in moves if isinstance(mv.get('id'), int))
icon_7_ids = [item for item in skill_icons if isinstance(item.get('id'), int) and 7000000 <= item['id'] <= 7999999]
missing_7 = sorted([item for item in icon_7_ids if item['id'] not in move_ids], key=lambda x: x['id'])

print(f'=== SkillIconIndex 中 7 开头但 moves.json 缺失的技能（共 {len(missing_7)} 个）===')
print(f'按 ID 范围分组:')
from collections import defaultdict
buckets = defaultdict(list)
for item in missing_7:
    bucket = item['id'] // 10000 * 10000
    buckets[bucket].append(item)
for bucket in sorted(buckets.keys()):
    items = buckets[bucket]
    print(f'\n  {bucket}-{bucket+9999}: {len(items)} 个')
    for it in items[:20]:
        name = it.get('localized', {}).get('zh', {}).get('name', it.get('name', '?'))
        desc = it.get('localized', {}).get('zh', {}).get('description', '')[:50]
        print(f'    id={it["id"]}, name="{name}", desc="{desc}"')
    if len(items) > 20:
        print(f'    ... 还有 {len(items) - 20} 个')

# ── 重点查看 7160340-7160400 周围（萌2 邻居） ──
print('\n=== 7160330-7160400 范围 SkillIconIndex 详情 ===')
for item in skill_icons:
    iid = item.get('id')
    if isinstance(iid, int) and 7160330 <= iid <= 7160400:
        name = item.get('localized', {}).get('zh', {}).get('name', item.get('name', '?'))
        desc = item.get('localized', {}).get('zh', {}).get('description', '')
        in_moves = '✓' if iid in move_ids else '✗'
        print(f'  id={iid}, name="{name}", in_moves={in_moves}, desc="{desc[:60]}"')

# ── 本地数据库 skills 表是否有"萌2"或"萌"开头的技能 ──
print('\n=== 本地 skills 表中"萌"开头的技能 ===')
conn = sqlite3.connect(str(DB_PATH))
cur = conn.cursor()
cur.execute("SELECT skill_uid, name, game_skill_id, type FROM skills WHERE name LIKE '萌%' ORDER BY name LIMIT 50")
rows = cur.fetchall()
print(f'共 {len(rows)} 条:')
for r in rows:
    print(f'  skill_uid={r[0]}, name="{r[1]}", game_skill_id={r[2]}, type={r[3]}')

# ── 看本地 skills 表已有的 game_skill_id 范围 ──
print('\n=== 本地 skills 表 game_skill_id 字段范围 ===')
cur.execute('SELECT COUNT(*) FROM skills WHERE game_skill_id IS NOT NULL')
print(f'有 game_skill_id 的行数: {cur.fetchone()[0]}')
cur.execute('SELECT MIN(game_skill_id), MAX(game_skill_id) FROM skills WHERE game_skill_id IS NOT NULL')
mn, mx = cur.fetchone()
print(f'范围: {mn} ~ {mx}')

# 7160000-7170000 范围
cur.execute(
    'SELECT skill_uid, name, game_skill_id FROM skills '
    'WHERE game_skill_id BETWEEN 7160000 AND 7170000 ORDER BY game_skill_id'
)
rows = cur.fetchall()
print(f'\n7160000-7170000 范围本地 skills 表共 {len(rows)} 条:')
for r in rows:
    print(f'  {r}')

# ── 检查 7160350 是否已被某 skill 行的 game_skill_id 引用 ──
print('\n=== 本地 skills 表 game_skill_id=7160350 ===')
cur.execute('SELECT skill_uid, name, type, category FROM skills WHERE game_skill_id = ?', (7160350,))
row = cur.fetchone()
if row:
    print(f'  找到: skill_uid={row[0]}, name="{row[1]}", type={row[2]}, category={row[3]}')
else:
    print('  未找到（即 skills 表也没有这个技能）')

conn.close()
