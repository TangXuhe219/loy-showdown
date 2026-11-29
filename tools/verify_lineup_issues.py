"""验证阵容码导入问题的根因诊断脚本。"""
import sqlite3
import json
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'
COUNTER_JSON = Path(__file__).resolve().parent.parent / 'assets' / 'seed_data' / 'counter_skill_ids.json'

conn = sqlite3.connect(DB_PATH)
cur = conn.cursor()

print('=== 1. 火巨人(baseConfId=3756)的精灵映射 ===')
cur.execute('''
    SELECT g.game_base_conf_id, g.local_pet_form_uid, pf.pet_name, pf.form_name, pf.pokedex_no
    FROM game_pet_id_maps g
    JOIN pet_forms pf ON pf.form_uid = g.local_pet_form_uid
    WHERE g.game_base_conf_id = 3756
''')
rows = cur.fetchall()
if rows:
    for r in rows:
        print(f'  baseConfId={r[0]}, form_uid={r[1]}, pet_name={r[2]}, form_name={r[3]}, pokedex_no={r[4]}')
else:
    print('  无映射')

print()
print('=== 2. 关键 game_skill_id 在 game_skill_id_maps 的映射 ===')
for gid in [7040650, 7070290, 7120230, 7120220, 7120270, 7120251, 7070270]:
    cur.execute('''
        SELECT g.game_skill_id, g.local_skill_uid, s.name, s.category
        FROM game_skill_id_maps g
        LEFT JOIN skills s ON s.skill_uid = g.local_skill_uid
        WHERE g.game_skill_id = ?
    ''', (gid,))
    rows = cur.fetchall()
    if rows:
        for r in rows:
            print(f'  {r[0]} -> uid={r[1]}, name={r[2]}, category={r[3]}')
    else:
        print(f'  {gid} -> 无映射')

print()
print('=== 3. skills 表中关键技能名 ===')
for name in ['焚身', '腐化', '鸩毒', '相位移动', '过山车', '焚炎斩', '毒泡泡', '以毒攻毒']:
    cur.execute('SELECT skill_uid, name, category FROM skills WHERE name = ?', (name,))
    rows = cur.fetchall()
    if rows:
        for r in rows:
            print(f'  {r[1]}: uid={r[0]}, category={r[2]}')
    else:
        print(f'  {name} -> 不存在')

print()
print('=== 4. 关键 ID 在 counter_skill_ids.json ===')
with open(COUNTER_JSON, 'r', encoding='utf-8') as f:
    counter_skills = json.load(f)
for cs in counter_skills:
    if cs['id'] in [7040650, 7070290, 7120230, 7120220, 7120270, 7120251, 7070270]:
        desc = cs['description'][:40] if len(cs['description']) > 40 else cs['description']
        print(f'  {cs["id"]}: name={cs["name"]}, desc={desc}')

print()
print('=== 5. 检查 _findSkillByGameId 逻辑（game_skill_id_maps vs skills.game_skill_id）===')
# 检查 skills 表是否有 game_skill_id 列
cur.execute('PRAGMA table_info(skills)')
cols = [c[1] for c in cur.fetchall()]
print(f'  skills 表列名: {cols}')

conn.close()
