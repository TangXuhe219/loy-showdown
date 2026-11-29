"""从 pak-public-kit 本地数据补充缺失的进化链/身高体重/种族值。

数据源优先级：
1. 进化链：pets/{id}.json 的 evolution_tree 字段（完整进化树）
2. 身高/体重：pets/{id}.json 的 breeding 字段（精确范围）+ PETBASE_CONF.json（回退）
3. 种族值：Pets.json 的 base_hp 等字段（leader 形态可能为 0，需 Bwiki 补充）

补充策略：
- 只补充 NULL/0 的字段，不覆盖已有数据（红线规则）
- 进化链：通过 evolution_tree 构建 evolves_from_uid 关系
- 身高体重：从 breeding 字段或 PETBASE_CONF.json 填充
- 种族值：从 Pets.json 填充（仅非 0 值）

设计原则：
- 单事务执行，异常自动回滚
- 红线字段（pokedex_no/pet_name/form_name）不修改
- 属性变化视为假数据（不更新现有精灵属性）
"""
import json
import logging
import os
import sqlite3
import sys
import time

DB_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)
PAK_DATA_DIR = 'temp_references/github_references/pak-public-kit/output/data'
PETBASE_PATH = os.path.join(PAK_DATA_DIR, 'tables', 'PETBASE_CONF.json')

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
)
log = logging.getLogger(__name__)


def load_json(path):
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def main():
    start_time = time.time()
    log.info('=' * 60)
    log.info('从 pak-public-kit 本地数据补充缺失数据')
    log.info('=' * 60)

    # ── 加载数据源 ──
    pets_json = load_json(os.path.join(PAK_DATA_DIR, 'Pets.json'))
    pets_dir = os.path.join(PAK_DATA_DIR, 'pets')

    # 构建 game_pet_id → pet 数据映射
    pak_by_id = {p['id']: p for p in pets_json}
    log.info('Pets.json 精灵数: %d', len(pak_by_id))

    # 加载 PETBASE_CONF.json（身高体重回退数据源）
    petbase_data = None
    if os.path.exists(PETBASE_PATH):
        petbase_data = load_json(PETBASE_PATH)
        petbase_rows = petbase_data.get('RocoDataRows', petbase_data)
        log.info('PETBASE_CONF.json 精灵数: %d', len(petbase_rows))
    else:
        log.warning('PETBASE_CONF.json 不存在')
        petbase_rows = {}

    # 构建 pet_name → height/weight 映射（PETBASE_CONF.json）
    name_to_hw = {}
    for _base_conf_id, entry in petbase_rows.items():
        name = entry.get('name', '')
        if name and name not in name_to_hw:
            name_to_hw[name] = {
                'height_min': entry.get('height_low'),
                'height_max': entry.get('height_high'),
                'weight_min': entry.get('weight_low'),
                'weight_max': entry.get('weight_high'),
            }

    # ── 连接数据库 ──
    conn = sqlite3.connect(DB_PATH)
    conn.execute('PRAGMA foreign_keys = OFF')
    cur = conn.cursor()

    try:
        conn.execute('BEGIN')

        # ══════════════════════════════════════
        # 阶段 A：补充进化链（evolves_from_uid + evolution_stage）
        # ══════════════════════════════════════
        log.info('=' * 60)
        log.info('阶段 A：补充进化链')
        log.info('=' * 60)

        # 1. 从 pets/{id}.json 的 evolution_tree 构建进化关系
        # evolution_tree.stages 是按 depth 排序的进化阶段
        # 每个 stage 有 monsters 列表（同阶段可能有多个分支）
        # evolves_from_id = 上一阶段对应精灵的 game_pet_id

        # 构建 game_pet_id → form_uid 映射（数据库现有）
        cur.execute('SELECT game_pet_id, form_uid FROM pet_forms WHERE game_pet_id IS NOT NULL')
        game_id_to_form_uid = {}
        for game_id, form_uid in cur.fetchall():
            game_id_to_form_uid[game_id] = form_uid
        log.info('数据库 game_pet_id → form_uid 映射: %d', len(game_id_to_form_uid))

        # 遍历所有精灵详情文件，构建进化关系
        evo_updated = 0
        evo_skipped = 0
        evo_not_found = 0

        for game_id, form_uid in game_id_to_form_uid.items():
            detail_path = os.path.join(pets_dir, '%s.json' % game_id)
            if not os.path.exists(detail_path):
                evo_not_found += 1
                continue

            detail = load_json(detail_path)
            evo_tree = detail.get('evolution_tree')
            if not evo_tree or not evo_tree.get('stages'):
                evo_not_found += 1
                continue

            stages = evo_tree['stages']
            # 找到当前精灵在进化树中的位置
            current_depth = None
            for stage in stages:
                for monster in stage.get('monsters', []):
                    if monster['id'] == game_id:
                        current_depth = stage['depth']
                        break
                if current_depth is not None:
                    break

            if current_depth is None:
                evo_not_found += 1
                continue

            # evolution_stage = current_depth + 1（depth 从 0 开始）
            evolution_stage = current_depth + 1

            # 找到前一阶段的精灵（evolves_from）
            evolves_from_uid = None
            if current_depth > 0:
                prev_stage = stages[current_depth - 1]
                # 取前一阶段的第一个精灵作为进化来源
                prev_monsters = prev_stage.get('monsters', [])
                if prev_monsters:
                    prev_game_id = prev_monsters[0]['id']
                    evolves_from_uid = game_id_to_form_uid.get(prev_game_id)

            # 检查是否需要更新
            cur.execute(
                'SELECT evolves_from_uid, evolution_stage FROM pet_forms WHERE form_uid = ?',
                (form_uid,),
            )
            row = cur.fetchone()
            if not row:
                evo_not_found += 1
                continue

            current_evolves_from, current_stage = row
            needs_update = False

            if current_evolves_from is None and evolves_from_uid is not None:
                needs_update = True
            if current_stage != evolution_stage:
                # 只在当前 stage 为 NULL 或不一致时更新
                # 注意：不强制覆盖，只在需要时更新
                if current_stage is None or current_stage == 0:
                    needs_update = True

            if needs_update:
                if evolves_from_uid is not None:
                    cur.execute(
                        'UPDATE pet_forms SET evolves_from_uid = ?, evolution_stage = ? WHERE form_uid = ?',
                        (evolves_from_uid, evolution_stage, form_uid),
                    )
                else:
                    cur.execute(
                        'UPDATE pet_forms SET evolution_stage = ? WHERE form_uid = ?',
                        (evolution_stage, form_uid),
                    )
                evo_updated += 1
            else:
                evo_skipped += 1

        log.info('进化链补充: 更新 %d, 跳过 %d, 未找到 %d', evo_updated, evo_skipped, evo_not_found)

        # ══════════════════════════════════════
        # 阶段 B：补充身高/体重
        # ══════════════════════════════════════
        log.info('=' * 60)
        log.info('阶段 B：补充身高/体重')
        log.info('=' * 60)

        # 找出身高/体重缺失的精灵
        cur.execute('''
            SELECT form_uid, pokedex_no, pet_name, game_pet_id 
            FROM pet_forms 
            WHERE height_min IS NULL OR weight_min IS NULL
        ''')
        missing_hw = cur.fetchall()
        log.info('身高/体重缺失的精灵: %d', len(missing_hw))

        hw_updated = 0
        hw_from_breeding = 0
        hw_from_petbase = 0
        hw_not_found = 0

        for form_uid, pokedex_no, pet_name, game_pet_id in missing_hw:
            height_min = height_max = weight_min = weight_max = None

            # 优先级 1：从 pets/{id}.json 的 breeding 字段获取
            if game_pet_id is not None:
                detail_path = os.path.join(pets_dir, '%s.json' % game_pet_id)
                if os.path.exists(detail_path):
                    detail = load_json(detail_path)
                    breeding = detail.get('breeding', {})
                    if breeding:
                        height_min = breeding.get('height_low')
                        height_max = breeding.get('height_high')
                        weight_min = breeding.get('weight_low')
                        weight_max = breeding.get('weight_high')

            if height_min is not None:
                hw_from_breeding += 1
            else:
                # 优先级 2：从 PETBASE_CONF.json 获取（按 pet_name 匹配）
                hw = name_to_hw.get(pet_name)
                if hw:
                    height_min = hw['height_min']
                    height_max = hw['height_max']
                    weight_min = hw['weight_min']
                    weight_max = hw['weight_max']
                    hw_from_petbase += 1

            if height_min is not None or weight_min is not None:
                cur.execute('''
                    UPDATE pet_forms 
                    SET height_min = ?, height_max = ?, weight_min = ?, weight_max = ?
                    WHERE form_uid = ?
                ''', (height_min, height_max, weight_min, weight_max, form_uid))
                hw_updated += 1
            else:
                hw_not_found += 1

        log.info('身高/体重补充: 更新 %d (breeding=%d, petbase=%d), 未找到 %d',
                 hw_updated, hw_from_breeding, hw_from_petbase, hw_not_found)

        # ══════════════════════════════════════
        # 阶段 C：补充种族值（仅 pak 中非 0 的值）
        # ══════════════════════════════════════
        log.info('=' * 60)
        log.info('阶段 C：补充种族值（pak 中非 0 的值）')
        log.info('=' * 60)

        # 找出种族值全 0 的精灵
        cur.execute('''
            SELECT form_uid, pokedex_no, pet_name, form_name, game_pet_id, form_type
            FROM pet_forms 
            WHERE hp = 0 AND attack = 0 AND magic_attack = 0 
               AND defense = 0 AND magic_defense = 0 AND speed = 0
        ''')
        zero_stats = cur.fetchall()
        log.info('种族值全 0 的精灵: %d', len(zero_stats))

        stats_updated = 0
        stats_from_pak = 0
        stats_from_base = 0  # 从基础形态继承
        stats_not_found = 0

        for form_uid, pokedex_no, pet_name, form_name, game_pet_id, form_type in zero_stats:
            hp = atk = mag = def_ = magdef = spd = 0

            # 优先级 1：从 Pets.json 获取（leader 形态可能有种族值）
            if game_pet_id is not None and game_pet_id in pak_by_id:
                pak_pet = pak_by_id[game_pet_id]
                hp = pak_pet.get('base_hp', 0)
                atk = pak_pet.get('base_phy_atk', 0)
                mag = pak_pet.get('base_mag_atk', 0)
                def_ = pak_pet.get('base_phy_def', 0)
                magdef = pak_pet.get('base_mag_def', 0)
                spd = pak_pet.get('base_spd', 0)

            if hp > 0:
                stats_from_pak += 1
            else:
                # 优先级 2：从详情文件获取
                if game_pet_id is not None:
                    detail_path = os.path.join(pets_dir, '%s.json' % game_pet_id)
                    if os.path.exists(detail_path):
                        detail = load_json(detail_path)
                        hp = detail.get('base_hp', 0)
                        atk = detail.get('base_phy_atk', 0)
                        mag = detail.get('base_mag_atk', 0)
                        def_ = detail.get('base_phy_def', 0)
                        magdef = detail.get('base_mag_def', 0)
                        spd = detail.get('base_spd', 0)

            if hp > 0:
                stats_from_pak += 1
            elif form_type == 'leader':
                # 优先级 3：leader 形态从基础形态继承种族值
                # 通过 evolves_from_uid 查找基础形态
                cur.execute(
                    'SELECT hp, attack, magic_attack, defense, magic_defense, speed '
                    'FROM pet_forms WHERE form_uid = '
                    '(SELECT evolves_from_uid FROM pet_forms WHERE form_uid = ?)',
                    (form_uid,),
                )
                row = cur.fetchone()
                if row and row[0] > 0:
                    hp, atk, mag, def_, magdef, spd = row
                    stats_from_base += 1

            if hp > 0:
                cur.execute('''
                    UPDATE pet_forms 
                    SET hp = ?, attack = ?, magic_attack = ?, 
                        defense = ?, magic_defense = ?, speed = ?,
                        stat_total = ?
                    WHERE form_uid = ?
                ''', (hp, atk, mag, def_, magdef, spd,
                      hp + atk + mag + def_ + magdef + spd, form_uid))
                stats_updated += 1
            else:
                stats_not_found += 1

        log.info('种族值补充: 更新 %d (pak=%d, base=%d), 仍缺失 %d（需 Bwiki 爬取）',
                 stats_updated, stats_from_pak, stats_from_base, stats_not_found)

        conn.commit()
        log.info('全部完成，已提交事务')

    except Exception as e:
        conn.rollback()
        log.error('执行失败，已回滚: %s', e)
        import traceback
        traceback.print_exc()
        raise
    finally:
        conn.close()

    elapsed = time.time() - start_time
    log.info('总耗时: %.1f 秒', elapsed)


if __name__ == '__main__':
    main()
