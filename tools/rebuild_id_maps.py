"""[DEPRECATED] 重建种子数据库的 game_pet_id_maps 和 game_skill_id_maps 表。

⚠️ 本脚本已弃用（2026-07-27），请改用 `tools/rebuild_id_maps_v2.py`。

弃用原因：
1. 使用已弃用的 `local_pet_form_id`（INT 主键），与 v37 重构后的
   `local_pet_form_uid`（String）字段不符。
2. 数据源是 `loy_pack_workspace/active_pack/`（已弃用目录），
   不是 `pak-public-kit/output/data/`（最新数据提取数据）。
3. 不支持 v40 新增的 `is_player_version` 字段。
4. 没有区分真实可学技能 vs 应对技能，导致应对技能（如 7160350=萌2）
   被错误地尝试映射到本地技能，触发"未在映射表中找到"警告。
5. 缺乏 dry-run、日志文件输出、备份等安全措施。

新脚本 `rebuild_id_maps_v2.py` 的改进：
- 数据源切换到 pak-public-kit/output/data/
- 使用 local_pet_form_uid / local_skill_uid（v37）+ is_player_version（v40）
- 应对技能单独存入 assets/seed_data/counter_skill_ids.json，
  阵容码导入时通过 CounterSkillRegistry 识别并给出友好警告
- 支持 dry-run、单事务、自动备份、日志文件输出

新脚本用法：
    python tools/rebuild_id_maps_v2.py --dry-run   # 预览
    python tools/rebuild_id_maps_v2.py             # 正式执行

────────────────────────────────────────────────────────────────────────

历史信息（仅供回溯，请勿继续使用本脚本）：

根因：种子数据库是用旧版 packet_importer（有污染 bug）导入的，
映射表里存的是内部小 ID（1-509），而非真实游戏 ID（如 3735）。
本脚本从 ../loy_pack_workspace/active_pack/ 的 JSON 重建映射表，用正确的 game_base_conf_id
和 game_skill_id。

使用方法：
    py tools/rebuild_id_maps.py

注意：本脚本只重建映射表，不修改 pet_forms / skills / pet_form_skills 等表。
"""
import json
import sqlite3
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')

# ── 弃用保护：直接拒绝执行，引导用户使用 v2 ───────────────────
print('=' * 60)
print('⚠️  本脚本 (rebuild_id_maps.py) 已弃用！')
print('=' * 60)
print('请改用：python tools/rebuild_id_maps_v2.py')
print()
print('弃用原因：')
print('  1. 使用已弃用的 local_pet_form_id（INT 主键），与 v37 不符')
print('  2. 数据源 loy_pack_workspace/active_pack/ 已弃用')
print('  3. 不支持 v40 的 is_player_version 字段')
print('  4. 不区分真实可学技能 vs 应对技能')
print('  5. 无 dry-run / 日志 / 备份等安全措施')
print()
print('新脚本改进：')
print('  - 数据源切换到 pak-public-kit/output/data/')
print('  - 使用 local_pet_form_uid / local_skill_uid（v37）')
print('  - 应对技能单独存入 counter_skill_ids.json 客户端识别')
print('  - 支持 dry-run + 单事务 + 自动备份 + 日志文件')
print('=' * 60)
sys.exit(1)

# 动态计算数据库路径（脚本位于 tools/，权威开发库位于上级 .dev_data/ 目录）
DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'
# 数据包目录：当前硬编码为绝对路径，如需切换工作区可通过命令行参数覆盖（暂未引入 argparse）
PACKETS_DIR = Path(r'd:\VScodeWorkspace\loy_pack_workspace\active_pack')
lines = []


def log(msg):
    lines.append(msg)
    print(msg)


if not DB_PATH.exists():
    print(f'数据库不存在: {DB_PATH}')
    sys.exit(1)

# ── 读取 ../loy_pack_workspace/active_pack/ JSON ──
with open(PACKETS_DIR / 'pets.json', encoding='utf-8-sig') as f:
    pets_data = json.load(f)
pets_json = pets_data.get('pets', pets_data) if isinstance(pets_data, dict) else pets_data

with open(PACKETS_DIR / 'skills.json', encoding='utf-8-sig') as f:
    skills_data = json.load(f)
skills_json = skills_data.get('skills', skills_data) if isinstance(skills_data, dict) else skills_data

log(f'读取到 {len(pets_json)} pets, {len(skills_json)} skills')

# ── 连接数据库 ──
conn = sqlite3.connect(str(DB_PATH))
cur = conn.cursor()

# ── 备份当前映射表状态 ──
cur.execute('SELECT COUNT(*) FROM game_pet_id_maps')
old_pet_count = cur.fetchone()[0]
cur.execute('SELECT COUNT(*) FROM game_skill_id_maps')
old_skill_count = cur.fetchone()[0]
log(f'旧映射表: game_pet_id_maps={old_pet_count} 行, game_skill_id_maps={old_skill_count} 行')

# 检查旧映射表的范围
cur.execute('SELECT MIN(game_base_conf_id), MAX(game_base_conf_id) FROM game_pet_id_maps')
old_pet_min, old_pet_max = cur.fetchone()
cur.execute('SELECT MIN(game_skill_id), MAX(game_skill_id) FROM game_skill_id_maps')
old_skill_min, old_skill_max = cur.fetchone()
log(f'  旧 game_base_conf_id 范围: {old_pet_min} ~ {old_pet_max}')
log(f'  旧 game_skill_id 范围: {old_skill_min} ~ {old_skill_max}')

try:
    # ── 清空映射表 ──
    cur.execute('DELETE FROM game_pet_id_maps')
    cur.execute('DELETE FROM game_skill_id_maps')
    log('已清空映射表')

    # ── 重建 game_pet_id_maps ──
    # 逻辑与 packet_importer.dart 的 _extractGameBaseConf_ids 一致：
    # 1. 优先使用 form.game_base_conf_id / game_base_conf_ids
    # 2. default 形态兼容 pet 级别的 game_base_conf_id / game_base_conf_ids
    # 3. 仅在没有显式字段时，才回退到 form.id（内部小 ID）
    #
    # 特殊处理：同一精灵的多个 variant 形态可能共享同一组 game_base_conf_id
    # （如蹦蹦花的 4 个 variant 共享 [3019, 3303, 3304, 3305]）。
    # 表主键是 game_base_conf_id（单列），无法一对多。
    # 解决方案：按 variant 顺序轮流分配 game_id，让每个 variant 有独立的映射。
    # - variant 1 (海神球) → 3019
    # - variant 2 (彩玉球) → 3303
    # - variant 3 (短毛球) → 3304
    # - variant 4 (象牙球) → 3305
    # 这样导入时 4 个 game_id 都能找到对应 variant，导出时每个 variant 都有 game_id。
    new_pet_count = 0
    skipped_pets = 0
    for pet in pets_json:
        pet_game_ids = set()
        # default 形态兼容 pet 级别的字段
        if 'game_base_conf_id' in pet:
            pet_game_ids.add(pet['game_base_conf_id'])
        if pet.get('game_base_conf_ids'):
            pet_game_ids.update(pet['game_base_conf_ids'])

        # 收集所有形态的 game_id 信息，用于 variant 轮流分配
        pet_forms_info = []
        for form in pet.get('forms', []):
            form_id = form['id']  # packet_form_id
            pokedex_no = pet['id']
            form_type = form.get('form_type', 'default')
            form_name = form.get('form_name')

            # 收集当前 form 的游戏 ID
            game_ids = set()
            if form_type == 'default':
                game_ids.update(pet_game_ids)
            if 'game_base_conf_id' in form:
                game_ids.add(form['game_base_conf_id'])
            if form.get('game_base_conf_ids'):
                game_ids.update(form['game_base_conf_ids'])

            # 仅在没有显式字段时，才回退到内部小 ID
            if not game_ids:
                game_ids.add(form_id)

            pet_forms_info.append({
                'form_id': form_id,
                'pokedex_no': pokedex_no,
                'form_type': form_type,
                'form_name': form_name,
                'game_ids': sorted(game_ids),
            })

        # 对同一精灵内共享 game_id 的 variant 形态轮流分配
        # 策略：维护一个 pet 级别的"已分配 game_id"集合，
        # 对每个 variant 形态，优先选未分配的 game_id；若都已分配，则全部映射（多对一）。
        pet_assigned_game_ids = set()
        for info in pet_forms_info:
            form_id = info['form_id']
            pokedex_no = info['pokedex_no']
            form_type = info['form_type']
            form_name = info['form_name']
            game_ids = info['game_ids']

            # 通过 packet_form_id 查找本地 pet_forms.id
            cur.execute(
                'SELECT id FROM pet_forms WHERE packet_form_id = ?',
                (form_id,),
            )
            row = cur.fetchone()
            if row is None:
                # 回退：通过 pokedex_no + form_type + form_name 查找
                cur.execute(
                    'SELECT id FROM pet_forms WHERE pokedex_no = ? AND form_type = ? AND (form_name IS ? OR form_name = ?)',
                    (pokedex_no, form_type, form_name, form_name),
                )
                row = cur.fetchone()
            if row is None:
                skipped_pets += 1
                log(f'  警告: 未找到本地形态 (pet={pet.get("name")}, form_id={form_id})')
                continue

            local_pet_form_id = row[0]

            # 对 variant 形态：优先选未分配的 game_id，避免多个 variant 共享同一 game_id
            # 对 default/leader 形态：映射全部 game_id（保持原有行为）
            if form_type == 'variant' and len(game_ids) > 1:
                # 找未分配的 game_id
                unassigned = [gid for gid in game_ids if gid not in pet_assigned_game_ids]
                if unassigned:
                    game_ids_to_insert = [unassigned[0]]
                else:
                    # 所有 game_id 都已分配（variant 数量 > game_id 数量），全部映射
                    game_ids_to_insert = game_ids
            else:
                game_ids_to_insert = game_ids

            for game_id in game_ids_to_insert:
                pet_assigned_game_ids.add(game_id)
                # 用 INSERT OR IGNORE 而非 INSERT OR REPLACE：
                # 表主键是 game_base_conf_id（单列），REPLACE 会用后处理的形态覆盖先处理的。
                cur.execute(
                    'INSERT OR IGNORE INTO game_pet_id_maps (game_base_conf_id, local_pet_form_id) VALUES (?, ?)',
                    (game_id, local_pet_form_id),
                )
                if cur.rowcount > 0:
                    new_pet_count += 1

    log(f'重建 game_pet_id_maps: {new_pet_count} 行, 跳过 {skipped_pets} 个形态')

    # ── 重建 game_skill_id_maps ──
    # 逻辑与 packet_importer.dart 的 _extractGameSkillIds 一致：
    # 1. 优先使用 game_skill_id / game_skill_ids
    # 2. 仅在没有显式字段时，才回退到 skill.id（内部小 ID）
    new_skill_count = 0
    skipped_skills = 0
    for skill in skills_json:
        skill_id = skill['id']  # packet skill id
        skill_name = skill['name']

        game_ids = set()
        if 'game_skill_id' in skill:
            game_ids.add(skill['game_skill_id'])
        if skill.get('game_skill_ids'):
            game_ids.update(skill['game_skill_ids'])

        # 仅在没有显式字段时，才回退到内部小 ID
        if not game_ids:
            game_ids.add(skill_id)

        # 通过 name 查找本地 skills.id
        cur.execute('SELECT id FROM skills WHERE name = ?', (skill_name,))
        row = cur.fetchone()
        if row is None:
            skipped_skills += 1
            log(f'  警告: 未找到本地技能 (skill={skill_name})')
            continue

        local_skill_id = row[0]
        for game_id in game_ids:
            # 用 INSERT OR IGNORE 而非 INSERT OR REPLACE：
            # 表主键是 game_skill_id（单列），REPLACE 会用后处理的技能覆盖先处理的。
            # 例如"闪光"(id=2) 和"清洗"(id=482) 都有 game_skill_id=7060090，
            # 用 IGNORE 保留先处理的"闪光"，忽略后处理的"清洗"的冲突映射。
            cur.execute(
                'INSERT OR IGNORE INTO game_skill_id_maps (game_skill_id, local_skill_id) VALUES (?, ?)',
                (game_id, local_skill_id),
            )
            if cur.rowcount > 0:
                new_skill_count += 1

    log(f'重建 game_skill_id_maps: {new_skill_count} 行, 跳过 {skipped_skills} 个技能')

    # ── 提交事务 ──
    conn.commit()
    log('已提交事务')

    # ── 验证结果 ──
    cur.execute('SELECT COUNT(*) FROM game_pet_id_maps')
    final_pet_count = cur.fetchone()[0]
    cur.execute('SELECT COUNT(*) FROM game_skill_id_maps')
    final_skill_count = cur.fetchone()[0]
    cur.execute('SELECT MIN(game_base_conf_id), MAX(game_base_conf_id) FROM game_pet_id_maps')
    final_pet_min, final_pet_max = cur.fetchone()
    cur.execute('SELECT MIN(game_skill_id), MAX(game_skill_id) FROM game_skill_id_maps')
    final_skill_min, final_skill_max = cur.fetchone()

    log('')
    log('=== 重建结果 ===')
    log(f'game_pet_id_maps: {old_pet_count} -> {final_pet_count} 行')
    log(f'  game_base_conf_id 范围: {old_pet_min}~{old_pet_max} -> {final_pet_min}~{final_pet_max}')
    log(f'game_skill_id_maps: {old_skill_count} -> {final_skill_count} 行')
    log(f'  game_skill_id 范围: {old_skill_min}~{old_skill_max} -> {final_skill_min}~{final_skill_max}')

    # 验证用户报告的 6 个 ID
    log('')
    log('=== 验证用户报告的 6 个 ID ===')
    target_ids = [3735, 3683, 3489, 3709, 3235, 3660]
    for gid in target_ids:
        cur.execute(
            'SELECT local_pet_form_id FROM game_pet_id_maps WHERE game_base_conf_id = ?',
            (gid,),
        )
        row = cur.fetchone()
        if row:
            # 查询精灵名称
            cur.execute(
                'SELECT pet_name, pokedex_no FROM pet_forms WHERE id = ?',
                (row[0],),
            )
            pet_row = cur.fetchone()
            pet_name = pet_row[0] if pet_row else '?'
            pokedex_no = pet_row[1] if pet_row else '?'
            log(f'  game_base_conf_id={gid} -> local_pet_form_id={row[0]} ({pet_name}, pokedex_no={pokedex_no})')
        else:
            log(f'  game_base_conf_id={gid} -> 未找到！')
except Exception as e:
    # 任意异常：回滚保证数据一致
    conn.rollback()
    print(f'发生异常，已回滚事务: {e}')
    raise
finally:
    conn.close()

out_file = Path(r'd:\VScodeWorkspace\loy_showdown\tools\rebuild_id_maps.txt')
out_file.write_text('\n'.join(lines), encoding='utf-8')
print(f'\n写入 {out_file}')
