"""pak-public-kit 数据补充脚本（阶段 3-4：补充特性表 + 导入缺失精灵）。

阶段 3：补充 traits 表
  - 从 SkillIconIndex.json 提取所有特性（20xxx/27xxx/28xxx/29xxx）
  - 计算 trait_uid，插入到 traits 表（跳过已存在的）
  - 更新 pet_forms.trait_uid（通过 pets/{id}.json 的 trait 信息匹配）

阶段 4：导入 129 个缺失精灵
  - 从 Pets.json + pets/{id}.json 加载 implemented=true 的缺失精灵
  - 分配 pokedex_no（从 2001 开始，default/variant 形态）
  - leader 形态的 pokedex_no = 基础形态的 pokedex_no
  - 计算 form_uid，插入到 pet_forms + pet_form_manual_overrides + pet_form_skills + game_pet_id_maps

设计原则：
- 单事务执行，异常自动回滚
- 红线字段不修改（现有 1-440 精灵不动）
- 属性变化视为假数据（不更新现有精灵属性）
- leader 形态种族值在 pak 中可能为 0，需从基础形态继承
"""
import hashlib
import json
import logging
import os
import sqlite3
import sys
import time

# ──────────────────────────────────────────
# 配置
# ──────────────────────────────────────────
DB_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)
PAK_DATA_DIR = 'temp_references/github_references/pak-public-kit/output/data'
NEW_POKEDEX_START = 2001  # 新精灵起始 pokedex_no

# ──────────────────────────────────────────
# 日志配置
# ──────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
)
log = logging.getLogger(__name__)


# ──────────────────────────────────────────
# 工具函数（与 fix_pak_data_supplement.py 共享逻辑）
# ──────────────────────────────────────────

def compute_form_uid(pokedex_no, form_type, form_name, pet_name,
                     primary_type, secondary_type, stats):
    hash_input = '%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s' % (
        pokedex_no,
        form_type or 'default',
        form_name or '',
        pet_name or '',
        primary_type or '',
        secondary_type or '',
        stats.get('hp', 0),
        stats.get('attack', 0),
        stats.get('magic_attack', 0),
        stats.get('defense', 0),
        stats.get('magic_defense', 0),
        stats.get('speed', 0),
    )
    return hashlib.sha256(hash_input.encode('utf-8')).hexdigest()[:16]


def compute_skill_uid(name, skill_type, category):
    hash_input = '%s|%s|%s' % (name or '', skill_type or '', category or '')
    return hashlib.sha256(hash_input.encode('utf-8')).hexdigest()[:16]


def compute_trait_uid(trait_name, description):
    hash_input = '%s|%s' % (trait_name, description)
    return hashlib.sha256(hash_input.encode('utf-8')).hexdigest()[:16]


def compute_semantic_form_id(family_id, pokedex_no, form_type):
    return '%s_%s_%s' % (family_id or 'unknown', pokedex_no, form_type or 'default')


def map_type_name(pak_name):
    mapping = {
        'Mechanical': 'machine',
        'Illusion': 'phantom',
        'Leader': 'normal',
    }
    return mapping.get(pak_name, pak_name[0].lower() + pak_name[1:])


def map_move_category(category):
    mapping = {
        'Physical Attack': 'physical',
        'Magic Attack': 'magical',
        'Defense': 'defense',
        'Status': 'status',
    }
    return mapping.get(category, 'status')


def load_json(path):
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


# ──────────────────────────────────────────
# 阶段 3：补充 traits 表
# ──────────────────────────────────────────

def phase3_supplement_traits(conn):
    """从 SkillIconIndex.json 补充缺失特性到 traits 表。

    SkillIconIndex.json 包含特性和技能的混合索引：
    - 20xxxx / 27xxxx / 28xxxx / 29xxxx = 特性
    - 7xxxxxx = 技能（不在此阶段处理）

    特性数据：
    - trait_id = SkillIconIndex.id
    - trait_name = SkillIconIndex.name
    - description = SkillIconIndex.description
    - icon_id = SkillIconIndex.icon_id
    - trait_uid = SHA-256(name|description)[:16]
    """
    cur = conn.cursor()
    log.info('=' * 60)
    log.info('阶段 3：补充 traits 表')
    log.info('=' * 60)

    # 加载 SkillIconIndex.json
    skill_idx_path = os.path.join(PAK_DATA_DIR, 'SkillIconIndex.json')
    skill_idx = load_json(skill_idx_path)

    # 筛选特性（2 开头的 ID：20xxxx/27xxxx/28xxxx/29xxxx）
    # 注意：30xxxx 的特性不在 SkillIconIndex.json 中，来自其他数据源，不在此处理
    trait_entries = []
    for entry in skill_idx:
        eid = entry.get('id')
        if eid is None:
            continue
        s = str(eid)
        # 特性 ID 前缀：20/27/28/29
        if s.startswith('2'):
            trait_entries.append(entry)

    log.info('SkillIconIndex.json 中特性条目: %d', len(trait_entries))

    # 查询现有 traits 表的 trait_id
    cur.execute('SELECT trait_id FROM traits')
    existing_trait_ids = set(row[0] for row in cur.fetchall())
    log.info('现有 traits 表记录: %d', len(existing_trait_ids))

    # 插入缺失的特性
    inserted = 0
    skipped = 0
    for entry in trait_entries:
        trait_id = entry['id']
        if trait_id in existing_trait_ids:
            skipped += 1
            continue

        trait_name = entry.get('name', '')
        description = entry.get('description', '')
        icon_id = entry.get('icon_id')

        if not trait_name:
            log.warning('特性 %s 缺少 name，跳过', trait_id)
            continue

        trait_uid = compute_trait_uid(trait_name, description)

        cur.execute(
            'INSERT OR IGNORE INTO traits (trait_id, trait_uid, trait_name, description, icon_id) '
            'VALUES (?, ?, ?, ?, ?)',
            (trait_id, trait_uid, trait_name, description, icon_id),
        )
        if cur.rowcount > 0:
            inserted += 1
            existing_trait_ids.add(trait_id)
        else:
            skipped += 1

    log.info('新增特性: %d，跳过已存在: %d', inserted, skipped)

    # 验证
    cur.execute('SELECT COUNT(*) FROM traits')
    total = cur.fetchone()[0]
    log.info('traits 表总数: %d', total)

    # ── 更新 pet_forms.trait_uid ──
    # 通过 pets/{id}.json 的 trait 信息，为缺失 trait_uid 的精灵补充引用
    log.info('─' * 40)
    log.info('更新 pet_forms.trait_uid 引用')

    # 查询 trait_uid 为 NULL 的精灵
    cur.execute('SELECT pokedex_no, pet_name, form_name, game_pet_id FROM pet_forms WHERE trait_uid IS NULL')
    null_trait_rows = cur.fetchall()
    log.info('trait_uid 为 NULL 的精灵: %d', len(null_trait_rows))

    if not null_trait_rows:
        log.info('无需更新，跳过')
        return

    # 构建 trait_name → trait_uid 映射
    cur.execute('SELECT trait_name, trait_uid FROM traits')
    trait_name_to_uid = {}
    for tname, tuid in cur.fetchall():
        trait_name_to_uid.setdefault(tname, tuid)

    # 加载 pet 详情，获取 trait 信息
    pets_dir = os.path.join(PAK_DATA_DIR, 'pets')
    updated = 0
    not_found = 0

    for pokedex_no, pet_name, form_name, game_pet_id in null_trait_rows:
        if game_pet_id is None:
            not_found += 1
            continue

        pet_detail_path = os.path.join(pets_dir, '%s.json' % game_pet_id)
        if not os.path.exists(pet_detail_path):
            not_found += 1
            continue

        pet_detail = load_json(pet_detail_path)
        trait = pet_detail.get('trait')
        if not trait:
            not_found += 1
            continue

        trait_name = trait.get('name')
        if not trait_name:
            not_found += 1
            continue

        trait_uid = trait_name_to_uid.get(trait_name)
        if not trait_uid:
            # 特性不在 traits 表中，先插入
            trait_id = trait.get('id')
            description = trait.get('description', '')
            icon_id = trait.get('icon_id')
            trait_uid = compute_trait_uid(trait_name, description)
            if trait_id:
                cur.execute(
                    'INSERT OR IGNORE INTO traits (trait_id, trait_uid, trait_name, description, icon_id) '
                    'VALUES (?, ?, ?, ?, ?)',
                    (trait_id, trait_uid, trait_name, description, icon_id),
                )
                trait_name_to_uid[trait_name] = trait_uid

        # 更新 pet_forms.trait_uid
        cur.execute(
            'UPDATE pet_forms SET trait_uid = ? WHERE pokedex_no = ? AND pet_name = ? AND form_name = ?',
            (trait_uid, pokedex_no, pet_name, form_name or ''),
        )
        if cur.rowcount > 0:
            updated += 1
        else:
            not_found += 1

    log.info('更新 trait_uid: %d，未找到特性: %d', updated, not_found)


# ──────────────────────────────────────────
# 阶段 4：导入缺失精灵
# ──────────────────────────────────────────

def phase4_import_missing_pets(conn):
    """导入 pak-public-kit 中 implemented=true 但数据库缺失的精灵。

    编号策略：
    - default/variant 形态：分配新 pokedex_no（从 2001 开始）
    - leader 形态：pokedex_no = 基础形态的 pokedex_no
      - 如果基础形态在数据库中（1-440），使用数据库中的 pokedex_no
      - 如果基础形态也在新导入中，使用新分配的 pokedex_no

    每个新精灵需要：
    1. 插入 pet_forms（含 form_uid/semantic_form_id）
    2. 插入 pet_form_manual_overrides（1:1 关联）
    3. 插入 pet_form_skills（技能关联）
    4. 插入 game_pet_id_maps（game_pet_id → form_uid 映射）
    """
    cur = conn.cursor()
    log.info('=' * 60)
    log.info('阶段 4：导入缺失精灵')
    log.info('=' * 60)

    # 加载 pak-public-kit 数据
    pets_json = load_json(os.path.join(PAK_DATA_DIR, 'Pets.json'))
    pets_dir = os.path.join(PAK_DATA_DIR, 'pets')

    # 只处理 implemented=true 的精灵
    impl_pets = [p for p in pets_json if p.get('implemented', True)]
    log.info('pak-public-kit implemented=true 精灵: %d', len(impl_pets))

    # 获取数据库已有的 game_pet_id
    cur.execute('SELECT DISTINCT game_pet_id FROM pet_forms WHERE game_pet_id IS NOT NULL')
    db_game_ids = set(row[0] for row in cur.fetchall())
    log.info('数据库已有 game_pet_id: %d', len(db_game_ids))

    # 找出缺失的精灵（implemented=true 但不在数据库中）
    missing_pets = [p for p in impl_pets if p['id'] not in db_game_ids]
    log.info('缺失的已实现精灵（初始）: %d', len(missing_pets))

    # ── 过滤无效/重复的 leader 形态 ──
    # 1. 跳过种族值全 0 的 leader 占位符（4xxx 系列，特性="？？？"）
    # 2. 跳过 13xxx 镜像数据（与 5xxx 完全相同）
    # 3. 同 (name, form) 的多个完整变体，只保留 id 最小的一个
    filtered_pets = []
    skipped_placeholder = 0
    skipped_mirror = 0
    skipped_dup = 0

    # 先收集完整数据的 leader 形态，按 (name, form) 分组
    leader_groups = {}
    non_leader_pets = []

    for pet in missing_pets:
        is_leader = pet.get('is_leader_form', False)
        game_id = pet['id']

        # 跳过 13xxx 镜像数据
        if game_id >= 13000000:
            skipped_mirror += 1
            continue

        if is_leader:
            # 检查是否为占位符（种族值全 0）
            stats_all_zero = (
                pet.get('base_hp', 0) == 0 and
                pet.get('base_phy_atk', 0) == 0 and
                pet.get('base_mag_atk', 0) == 0 and
                pet.get('base_phy_def', 0) == 0 and
                pet.get('base_mag_def', 0) == 0 and
                pet.get('base_spd', 0) == 0
            )
            if stats_all_zero:
                skipped_placeholder += 1
                continue

            localized = pet.get('localized', {}).get('zh', {})
            pet_name = localized.get('name', pet['name'])
            form_raw = pet.get('form', 'default')
            form_name = '' if form_raw == 'default' else form_raw
            key = (pet_name, form_name)

            if key not in leader_groups:
                leader_groups[key] = pet
            else:
                # 同 (name, form) 已有一个，跳过后续
                skipped_dup += 1
        else:
            non_leader_pets.append(pet)

    filtered_pets = non_leader_pets + list(leader_groups.values())
    log.info('过滤后: 跳过占位符 %d, 跳过镜像 %d, 跳过重复 %d, 剩余 %d',
             skipped_placeholder, skipped_mirror, skipped_dup, len(filtered_pets))
    missing_pets = filtered_pets

    if not missing_pets:
        log.info('无缺失精灵，跳过')
        return

    # 获取当前最大 pokedex_no
    cur.execute('SELECT MAX(pokedex_no) FROM pet_forms')
    max_pokedex = cur.fetchone()[0] or 440
    next_pokedex = max(NEW_POKEDEX_START, max_pokedex + 1)
    log.info('新精灵 pokedex_no 起始值: %d', next_pokedex)

    # 构建 game_pet_id → pokedex_no 映射（包含已有的 + 新分配的）
    # 用于 leader 形态查找基础形态的 pokedex_no
    game_id_to_pokedex = {}

    # 先加载已有的映射
    cur.execute('SELECT game_pet_id, pokedex_no FROM pet_forms WHERE game_pet_id IS NOT NULL')
    for game_id, pokedex in cur.fetchall():
        game_id_to_pokedex[game_id] = pokedex

    # 构建进化链映射：evolves_from_id → 基础形态信息
    # 用于 leader 形态确定 pokedex_no
    pak_by_id = {p['id']: p for p in pets_json}

    # 获取现有 skill_uid 集合（用于 pet_form_skills 引用）
    cur.execute('SELECT skill_uid FROM skills')
    existing_skill_uids = set(row[0] for row in cur.fetchall())

    # 获取现有 trait_uid 集合
    cur.execute('SELECT trait_uid FROM traits')
    existing_trait_uids = set(row[0] for row in cur.fetchall())
    # 同时构建 trait_name → trait_uid
    cur.execute('SELECT trait_name, trait_uid FROM traits')
    trait_name_to_uid = {}
    for tname, tuid in cur.fetchall():
        trait_name_to_uid.setdefault(tname, tuid)

    # ── 第一轮：分配 pokedex_no ──
    # 先处理 default/variant 形态（非 leader），再处理 leader 形态
    # 这样 leader 形态可以查到基础形态的 pokedex_no

    # 按 (is_leader, id) 排序：非 leader 先处理
    sorted_missing = sorted(missing_pets, key=lambda p: (p.get('is_leader_form', False), p['id']))

    pet_assignments = []  # [(pet_json, pokedex_no, form_type, form_name_normalized)]
    new_pokedex_counter = next_pokedex

    for pet in sorted_missing:
        is_leader = pet.get('is_leader_form', False)
        game_pet_id = pet['id']
        form_raw = pet.get('form', 'default')
        form_name = '' if form_raw == 'default' else form_raw

        # 获取精灵名
        localized = pet.get('localized', {}).get('zh', {})
        pet_name = localized.get('name', pet['name'])

        if is_leader:
            # leader 形态：pokedex_no = 基础形态的 pokedex_no
            evolves_from_id = pet.get('evolves_from_id')
            if evolves_from_id and evolves_from_id in game_id_to_pokedex:
                pokedex_no = game_id_to_pokedex[evolves_from_id]
            elif evolves_from_id and evolves_from_id in pak_by_id:
                # 基础形态也在缺失列表中，检查是否已分配
                if evolves_from_id in game_id_to_pokedex:
                    pokedex_no = game_id_to_pokedex[evolves_from_id]
                else:
                    # 基础形态还未处理，暂时跳过，第二轮处理
                    pet_assignments.append((pet, None, 'leader', form_name))
                    continue
            else:
                # 无法确定基础形态，用新编号
                pokedex_no = new_pokedex_counter
                new_pokedex_counter += 1
            form_type = 'leader'
        else:
            # default/variant 形态：分配新 pokedex_no
            pokedex_no = new_pokedex_counter
            new_pokedex_counter += 1
            form_type = 'variant' if form_name else 'default'

        game_id_to_pokedex[game_pet_id] = pokedex_no
        pet_assignments.append((pet, pokedex_no, form_type, form_name))

    # 第二轮：处理之前跳过的 leader 形态
    remaining_leaders = [(p, pn, ft, fn) for p, pn, ft, fn in pet_assignments if pn is None]
    pet_assignments = [(p, pn, ft, fn) for p, pn, ft, fn in pet_assignments if pn is not None]

    for pet, _, form_type, form_name in remaining_leaders:
        game_pet_id = pet['id']
        evolves_from_id = pet.get('evolves_from_id')
        if evolves_from_id and evolves_from_id in game_id_to_pokedex:
            pokedex_no = game_id_to_pokedex[evolves_from_id]
        else:
            pokedex_no = new_pokedex_counter
            new_pokedex_counter += 1

        game_id_to_pokedex[game_pet_id] = pokedex_no
        pet_assignments.append((pet, pokedex_no, form_type, form_name))

    log.info('pokedex_no 分配完成: %d 个精灵，编号范围 %d-%d',
             len(pet_assignments), next_pokedex, new_pokedex_counter - 1)

    # ── 第二轮：插入数据库 ──
    inserted_pets = 0
    inserted_skills_links = 0
    inserted_game_id_maps = 0
    errors = []

    for pet, pokedex_no, form_type, form_name in pet_assignments:
        game_pet_id = pet['id']
        localized = pet.get('localized', {}).get('zh', {})
        pet_name = localized.get('name', pet['name'])

        # 属性
        main_type = pet.get('main_type')
        sub_type = pet.get('sub_type')
        primary_type = map_type_name(main_type['name']) if main_type else 'normal'
        secondary_type = map_type_name(sub_type['name']) if sub_type else None

        # 种族值
        stats = {
            'hp': pet.get('base_hp', 0),
            'attack': pet.get('base_phy_atk', 0),
            'magic_attack': pet.get('base_mag_atk', 0),
            'defense': pet.get('base_phy_def', 0),
            'magic_defense': pet.get('base_mag_def', 0),
            'speed': pet.get('base_spd', 0),
        }

        # leader 形态种族值可能为 0，从基础形态继承
        is_leader = pet.get('is_leader_form', False)
        if is_leader and all(v == 0 for v in stats.values()):
            evolves_from_id = pet.get('evolves_from_id')
            if evolves_from_id and evolves_from_id in pak_by_id:
                base_pet = pak_by_id[evolves_from_id]
                stats = {
                    'hp': base_pet.get('base_hp', 0),
                    'attack': base_pet.get('base_phy_atk', 0),
                    'magic_attack': base_pet.get('base_mag_atk', 0),
                    'defense': base_pet.get('base_phy_def', 0),
                    'magic_defense': base_pet.get('base_mag_def', 0),
                    'speed': base_pet.get('base_spd', 0),
                }

        # 图片资源
        assets = pet.get('assets', {})
        head = assets.get('head', {}) if isinstance(assets, dict) else {}
        sprite_url = assets.get('portrait') if isinstance(assets, dict) else None
        icon_url = head.get('normal') if isinstance(head, dict) else None
        shiny_sprite_url = head.get('shiny') if isinstance(head, dict) else None
        has_shiny = 1 if shiny_sprite_url else 0

        # 进化信息
        evolves_from_id = pet.get('evolves_from_id')
        evolves_from_uid = None
        if evolves_from_id:
            # 查找基础形态的 form_uid
            base_game_id = evolves_from_id
            cur.execute(
                'SELECT form_uid FROM pet_forms WHERE game_pet_id = ? LIMIT 1',
                (base_game_id,),
            )
            row = cur.fetchone()
            if row:
                evolves_from_uid = row[0]

        # 进化阶段
        if is_leader:
            # leader 形态：基础形态阶段 + 1
            if evolves_from_id and evolves_from_id in pak_by_id:
                base_pet = pak_by_id[evolves_from_id]
                base_evolves = base_pet.get('evolves_from_id')
                evolution_stage = 3 if base_evolves else 2
            else:
                evolution_stage = 2
        else:
            evolution_stage = 2 if evolves_from_id else 1

        # 描述
        description = localized.get('description', '') if isinstance(localized, dict) else ''

        # 身高/体重（从详情文件获取）
        pet_detail_path = os.path.join(pets_dir, '%s.json' % game_pet_id)
        height_min = height_max = weight_min = weight_max = None
        trait_uid = None
        skills_list = []

        if os.path.exists(pet_detail_path):
            pet_detail = load_json(pet_detail_path)

            # 身高/体重
            breeding = pet_detail.get('breeding', {})
            if breeding:
                height_min = breeding.get('height_low')
                height_max = breeding.get('height_high')
                weight_min = breeding.get('weight_low')
                weight_max = breeding.get('weight_high')

            # 特性
            trait = pet_detail.get('trait')
            if trait:
                trait_name = trait.get('name')
                trait_description = trait.get('description', '')
                trait_id = trait.get('id')
                trait_icon_id = trait.get('icon_id')

                if trait_name:
                    trait_uid = trait_name_to_uid.get(trait_name)
                    if not trait_uid:
                        # 新特性，先插入 traits 表
                        trait_uid = compute_trait_uid(trait_name, trait_description)
                        if trait_id:
                            cur.execute(
                                'INSERT OR IGNORE INTO traits (trait_id, trait_uid, trait_name, description, icon_id) '
                                'VALUES (?, ?, ?, ?, ?)',
                                (trait_id, trait_uid, trait_name, trait_description, trait_icon_id),
                            )
                            if cur.rowcount > 0:
                                trait_name_to_uid[trait_name] = trait_uid
                                existing_trait_uids.add(trait_uid)

            # 技能关联
            # move_pool：升级技能
            for move_entry in pet_detail.get('move_pool', []):
                skills_list.append({
                    'game_skill_id': move_entry['id'],
                    'learn_method': 'level',
                    'learn_level': None,
                })

            # move_stones：技能石
            for stone_entry in pet_detail.get('move_stones', []):
                skills_list.append({
                    'game_skill_id': stone_entry['id'],
                    'learn_method': 'stone',
                    'learn_level': None,
                })

            # legacy_moves：血脉技能
            for legacy_entry in pet_detail.get('legacy_moves', []):
                move = legacy_entry.get('move')
                if move:
                    skills_list.append({
                        'game_skill_id': move['id'],
                        'learn_method': 'bloodline',
                        'learn_level': None,
                    })
        else:
            log.warning('精灵 %s (%s) 缺少详情文件', game_pet_id, pet_name)

        # 计算 form_uid
        form_uid = compute_form_uid(
            pokedex_no, form_type, form_name, pet_name,
            primary_type, secondary_type, stats,
        )

        # 检查 form_uid 是否已存在
        cur.execute('SELECT form_uid FROM pet_forms WHERE form_uid = ?', (form_uid,))
        if cur.fetchone():
            log.warning('form_uid 冲突: %s (%s, pokedex=%d)', pet_name, form_uid, pokedex_no)
            errors.append('form_uid 冲突: %s' % pet_name)
            continue

        family_id = 'family_%d' % pokedex_no
        semantic_form_id = compute_semantic_form_id(family_id, pokedex_no, form_type)

        # 插入 pet_forms
        cur.execute("""
            INSERT INTO pet_forms (
                packet_form_id, form_uid, semantic_form_id, obtainable,
                pokedex_no, form_type, pet_name, form_name,
                primary_type, secondary_type, family_id, description,
                evolution_stage, evolves_from_uid,
                hp, attack, magic_attack, defense, magic_defense, speed,
                trait_uid, has_shiny,
                sprite_url, shiny_sprite_url, icon_url,
                height_min, height_max, weight_min, weight_max,
                game_pet_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            None, form_uid, semantic_form_id, 1 if pet.get('implemented', True) else 0,
            pokedex_no, form_type, pet_name, form_name,
            primary_type, secondary_type, family_id, description,
            evolution_stage, evolves_from_uid,
            stats['hp'], stats['attack'], stats['magic_attack'],
            stats['defense'], stats['magic_defense'], stats['speed'],
            trait_uid, has_shiny,
            sprite_url, shiny_sprite_url, icon_url,
            height_min, height_max, weight_min, weight_max,
            game_pet_id,
        ))
        inserted_pets += 1

        # 插入 pet_form_manual_overrides（1:1 关联）
        cur.execute("""
            INSERT OR IGNORE INTO pet_form_manual_overrides (form_uid, is_used)
            VALUES (?, 1)
        """, (form_uid,))

        # 插入 game_pet_id_maps
        cur.execute(
            'INSERT OR IGNORE INTO game_pet_id_maps (game_base_conf_id, local_pet_form_uid) VALUES (?, ?)',
            (game_pet_id, form_uid),
        )
        inserted_game_id_maps += cur.rowcount

        # 插入 pet_form_skills
        for skill_info in skills_list:
            game_skill_id = skill_info['game_skill_id']
            # 通过 game_skill_id_maps 查找 skill_uid
            cur.execute(
                'SELECT local_skill_uid FROM game_skill_id_maps WHERE game_skill_id = ?',
                (game_skill_id,),
            )
            row = cur.fetchone()
            if row:
                skill_uid = row[0]
                cur.execute(
                    'INSERT OR IGNORE INTO pet_form_skills (pet_form_uid, skill_uid, learn_method, learn_level) '
                    'VALUES (?, ?, ?, ?)',
                    (form_uid, skill_uid, skill_info['learn_method'], skill_info['learn_level']),
                )
                inserted_skills_links += cur.rowcount
            else:
                # 技能不在 game_skill_id_maps 中，可能需要后续补充
                pass

    log.info('插入 pet_forms: %d', inserted_pets)
    log.info('插入 pet_form_skills: %d', inserted_skills_links)
    log.info('插入 game_pet_id_maps: %d', inserted_game_id_maps)
    if errors:
        log.warning('错误: %d', len(errors))
        for e in errors[:10]:
            log.warning('  %s', e)

    # 验证
    cur.execute('SELECT COUNT(*) FROM pet_forms')
    total = cur.fetchone()[0]
    log.info('pet_forms 表总数: %d', total)


# ──────────────────────────────────────────
# 主函数
# ──────────────────────────────────────────

def main():
    start_time = time.time()
    log.info('=' * 60)
    log.info('pak-public-kit 数据补充脚本（阶段 3-4）')
    log.info('=' * 60)

    conn = sqlite3.connect(DB_PATH)
    conn.execute('PRAGMA foreign_keys = OFF')

    try:
        conn.execute('BEGIN')
        phase3_supplement_traits(conn)
        phase4_import_missing_pets(conn)
        conn.commit()
        log.info('阶段 3-4 全部完成，已提交事务')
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
