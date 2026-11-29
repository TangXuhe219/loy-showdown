"""验证阵容码导入导出流程，模拟 Dart 代码的逻辑。

验证项：
1. 导入：用 game_base_conf_id 查找本地精灵（模拟 findLocalPetFormIdByGameId）
2. 导出：用本地精灵反查游戏 ID（模拟 findGameBaseConfIdByLocal，降序排序）
3. 导出技能：用本地技能反查游戏 ID（模拟 findGameSkillIdByLocal，降序排序）
   验证"防御"技能返回玩家版本 7020780 而非 NPC 版本 7000320
"""
import json
import sqlite3
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')

DB_PATH = Path(r'd:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite')
lines = []


def log(msg):
    lines.append(msg)
    print(msg)


conn = sqlite3.connect(str(DB_PATH))
cur = conn.cursor()

# ── 验证 1: 导入流程 ──
log('=== 验证 1: 导入流程（game_base_conf_id -> 本地精灵）===')
test_cases = [
    (3735, '机幕方舟'),
    (3683, '咕咕帽'),
    (3489, '小丑公爵'),
    (3709, '巨鼓象'),
    (3235, '帅帅魔偶'),
    (3660, '加油蟹'),
]
all_pass = True
for game_id, expected_name in test_cases:
    cur.execute(
        'SELECT local_pet_form_id FROM game_pet_id_maps WHERE game_base_conf_id = ?',
        (game_id,),
    )
    row = cur.fetchone()
    if row is None:
        log(f'  ❌ game_id={game_id}: 未找到映射')
        all_pass = False
        continue

    local_id = row[0]
    cur.execute('SELECT pet_name, pokedex_no FROM pet_forms WHERE id = ?', (local_id,))
    pet_row = cur.fetchone()
    if pet_row is None:
        log(f'  ❌ game_id={game_id}: local_id={local_id} 未找到 pet_form')
        all_pass = False
        continue

    pet_name, pokedex_no = pet_row
    status = '✅' if pet_name == expected_name else '❌'
    if pet_name != expected_name:
        all_pass = False
    log(f'  {status} game_id={game_id} -> local_id={local_id} -> {pet_name} (pokedex_no={pokedex_no})')

# ── 验证 2: 导出流程（本地精灵 -> game_base_conf_id，降序排序）──
log('')
log('=== 验证 2: 导出流程（本地精灵 -> game_base_conf_id，降序排序）===')
for game_id, expected_name in test_cases:
    # 先找到本地精灵 ID
    cur.execute(
        'SELECT local_pet_form_id FROM game_pet_id_maps WHERE game_base_conf_id = ?',
        (game_id,),
    )
    row = cur.fetchone()
    if row is None:
        continue
    local_id = row[0]

    # 模拟 findGameBaseConfIdByLocal：降序排序，取第一个
    cur.execute(
        'SELECT game_base_conf_id FROM game_pet_id_maps WHERE local_pet_form_id = ? ORDER BY game_base_conf_id DESC',
        (local_id,),
    )
    rows = cur.fetchall()
    if not rows:
        log(f'  ❌ local_id={local_id} ({expected_name}): 反查不到 game_id')
        all_pass = False
        continue

    returned_id = rows[0][0]
    all_ids = [r[0] for r in rows]
    status = '✅' if returned_id == game_id else '⚠️'
    log(f'  {status} local_id={local_id} ({expected_name}) -> game_id={returned_id} (所有映射: {all_ids})')

# ── 验证 3: 技能导出（"防御"技能应返回玩家版本 7020780）──
log('')
log('=== 验证 3: 技能导出（"防御"应返回玩家版本 7020780）===')
cur.execute("SELECT id FROM skills WHERE name = '防御'")
row = cur.fetchone()
if row is None:
    log('  ❌ 未找到"防御"技能')
    all_pass = False
else:
    skill_id = row[0]
    # 模拟 findGameSkillIdByLocal：降序排序，取第一个
    cur.execute(
        'SELECT game_skill_id FROM game_skill_id_maps WHERE local_skill_id = ? ORDER BY game_skill_id DESC',
        (skill_id,),
    )
    rows = cur.fetchall()
    all_ids = [r[0] for r in rows]
    returned_id = rows[0][0] if rows else None
    expected = 7020780
    status = '✅' if returned_id == expected else '❌'
    if returned_id != expected:
        all_pass = False
    log(f'  {status} "防御" (local_id={skill_id}) -> game_skill_id={returned_id} (所有映射: {all_ids})')
    log(f'     期望: {expected} (玩家版本), 实际: {returned_id}')

# ── 验证 4: 技能导出（其他多映射技能）──
log('')
log('=== 验证 4: 其他多映射技能的导出 ===')
test_skills = ['闪光', '光球', '潮涌', '借用', '贪婪']
for skill_name in test_skills:
    cur.execute("SELECT id FROM skills WHERE name = ?", (skill_name,))
    row = cur.fetchone()
    if row is None:
        log(f'  ❌ 未找到"{skill_name}"技能')
        continue
    skill_id = row[0]
    cur.execute(
        'SELECT game_skill_id FROM game_skill_id_maps WHERE local_skill_id = ? ORDER BY game_skill_id DESC',
        (skill_id,),
    )
    rows = cur.fetchall()
    all_ids = [r[0] for r in rows]
    returned_id = rows[0][0] if rows else None
    log(f'  ℹ️ "{skill_name}" (local_id={skill_id}) -> game_skill_id={returned_id} (所有映射: {all_ids})')

# ── 总结 ──
log('')
log('=== 总结 ===')
if all_pass:
    log('✅ 所有验证通过！阵容码导入导出应正常工作。')
else:
    log('❌ 部分验证失败，请检查上面的详情。')

conn.close()

out = Path(r'd:\VScodeWorkspace\loy_showdown\tools\verify_import_export.txt')
out.write_text('\n'.join(lines), encoding='utf-8')
print(f'\n写入 {out}')
