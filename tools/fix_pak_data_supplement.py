"""pak-public-kit 数据补充与修复脚本（阶段 1-2：清理特性误入 + 导入属性表）。

阶段 1：清理 skills 表中被误入的特性记录
  - skills 表中 game_skill_id 以 2 开头的记录是特性，不是技能
  - 同步清理 game_skill_id_maps 和 pet_form_skills 中的引用

阶段 2：导入属性表数据
  - 从 types.json 导入 18 种属性到 types 表（跳过 Leader）
  - 导入克制关系到 type_matchups 表

设计原则：
- 单事务执行，异常自动回滚
- 日志记录关键节点（开始/结束/处理行数/成功失败计数）
- 红线字段不修改（现有数据不动）
- 属性变化视为假数据（不更新现有精灵属性）
"""
import hashlib
import json
import logging
import os
import sqlite3
import sys
import time
from datetime import datetime

# ──────────────────────────────────────────
# 配置
# ──────────────────────────────────────────
DB_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)
PAK_DATA_DIR = 'temp_references/github_references/pak-public-kit/output/data'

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
# UID 计算函数（与 Dart 端完全一致）
# ──────────────────────────────────────────

def compute_form_uid(pokedex_no, form_type, form_name, pet_name,
                     primary_type, secondary_type, stats):
    """计算 form_uid（内容哈希，16 位十六进制）。

    与 packet_importer.dart 的 computeFormUid 完全一致：
    SHA-256(pokedexNo|form_type|form_name|pet_name|primary_type|secondary_type|
            hp|attack|magic_attack|defense|magic_defense|speed)[:16]
    """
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
    """计算 skill_uid（内容哈希，16 位十六进制）。

    与 packet_importer.dart 的 computeSkillUid 完全一致：
    SHA-256(name|type|category)[:16]
    """
    hash_input = '%s|%s|%s' % (name or '', skill_type or '', category or '')
    return hashlib.sha256(hash_input.encode('utf-8')).hexdigest()[:16]


def compute_trait_uid(trait_name, description):
    """计算 trait_uid（内容哈希，16 位十六进制）。

    与 packet_importer.dart 的 computeTraitUid 完全一致：
    SHA-256(trait_name|description)[:16]
    """
    hash_input = '%s|%s' % (trait_name, description)
    return hashlib.sha256(hash_input.encode('utf-8')).hexdigest()[:16]


def compute_semantic_form_id(family_id, pokedex_no, form_type):
    """计算语义化稳定 ID。"""
    return '%s_%s_%s' % (family_id or 'unknown', pokedex_no, form_type or 'default')


def map_type_name(pak_name):
    """pak-public-kit 属性名 → 项目 ElementType 枚举名。"""
    mapping = {
        'Mechanical': 'machine',
        'Illusion': 'phantom',
        'Leader': 'normal',
    }
    return mapping.get(pak_name, pak_name[0].lower() + pak_name[1:])


def map_move_category(category):
    """pak-public-kit move_category → 项目 category 映射。"""
    mapping = {
        'Physical Attack': 'physical',
        'Magic Attack': 'magical',
        'Defense': 'defense',
        'Status': 'status',
    }
    return mapping.get(category, 'status')


# ──────────────────────────────────────────
# 阶段 1：清理特性误入
# ──────────────────────────────────────────

def phase1_clean_traits_from_skills(conn):
    """清理 skills 表中被误入的特性记录。

    特性 ID 前缀：20xxxx / 27xxxx / 28xxxx / 29xxxx
    技能 ID 前缀：7xxxxxx

    清理顺序（外键安全）：
    1. 找出 skills 表中 2 开头的 skill_uid
    2. 从 pet_form_skills 删除引用这些 skill_uid 的记录
    3. 从 game_skill_id_maps 删除 game_skill_id 为 2 开头的记录
    4. 从 skills 表删除 2 开头的记录
    """
    cur = conn.cursor()
    log.info('=' * 60)
    log.info('阶段 1：清理 skills 表中被误入的特性记录')
    log.info('=' * 60)

    # 1. 找出被误入的特性 skill_uid
    cur.execute("""
        SELECT skill_uid, game_skill_id, name FROM skills
        WHERE game_skill_id IS NOT NULL
          AND CAST(game_skill_id AS TEXT) LIKE '2%'
    """)
    trait_rows = cur.fetchall()
    trait_uids = [row[0] for row in trait_rows]
    log.info('skills 表中误入的特性记录: %d 条', len(trait_rows))
    if not trait_uids:
        log.info('无需清理，跳过')
        return

    # 2. 从 pet_form_skills 删除引用
    placeholders = ','.join('?' * len(trait_uids))
    cur.execute(
        'DELETE FROM pet_form_skills WHERE skill_uid IN (%s)' % placeholders,
        trait_uids,
    )
    deleted_pfs = cur.rowcount
    log.info('从 pet_form_skills 删除引用: %d 条', deleted_pfs)

    # 3. 从 game_skill_id_maps 删除
    cur.execute("""
        DELETE FROM game_skill_id_maps
        WHERE CAST(game_skill_id AS TEXT) LIKE '2%'
    """)
    deleted_gsim = cur.rowcount
    log.info('从 game_skill_id_maps 删除: %d 条', deleted_gsim)

    # 4. 从 skills 表删除
    cur.execute("""
        DELETE FROM skills
        WHERE game_skill_id IS NOT NULL
          AND CAST(game_skill_id AS TEXT) LIKE '2%'
    """)
    deleted_skills = cur.rowcount
    log.info('从 skills 表删除特性记录: %d 条', deleted_skills)

    # 验证
    cur.execute('SELECT COUNT(*) FROM skills')
    remaining = cur.fetchone()[0]
    log.info('清理后 skills 表剩余: %d 条', remaining)

    cur.execute("""
        SELECT COUNT(*) FROM skills
        WHERE game_skill_id IS NOT NULL
          AND CAST(game_skill_id AS TEXT) LIKE '2%'
    """)
    remaining_trait = cur.fetchone()[0]
    log.info('清理后 skills 表中 2 开头记录: %d 条（应为 0）', remaining_trait)


# ──────────────────────────────────────────
# 阶段 2：导入属性表
# ──────────────────────────────────────────

def phase2_import_types(conn):
    """从 types.json 导入属性表数据。

    - types 表：18 种属性（跳过 Leader，无精灵/技能使用）
    - type_matchups 表：攻击方视角的克制关系
    """
    cur = conn.cursor()
    log.info('=' * 60)
    log.info('阶段 2：导入属性表数据')
    log.info('=' * 60)

    types_path = os.path.join(PAK_DATA_DIR, 'types.json')
    with open(types_path, 'r', encoding='utf-8') as f:
        types_json = json.load(f)

    # 检查是否已有数据
    cur.execute('SELECT COUNT(*) FROM types')
    existing_types = cur.fetchone()[0]
    if existing_types > 0:
        log.info('types 表已有 %d 行数据，先清空', existing_types)
        cur.execute('DELETE FROM types')
        cur.execute('DELETE FROM type_matchups')

    types_rows = []
    matchup_rows = []

    for type_entry in types_json:
        pak_name = type_entry['name']
        # 跳过 Leader 属性（无精灵/技能使用）
        if pak_name == 'Leader':
            log.info('跳过 Leader 属性（无精灵/技能使用）')
            continue

        zh_name = type_entry['localized']['zh']
        project_name = map_type_name(pak_name)

        # Types 表行
        types_rows.append({
            'id': type_entry['id'],
            'name_en': project_name,
            'name_zh': zh_name,
            'color': None,
        })

        # vulnerable_to：防守方被这些属性克制 → 攻击方克制防守方
        for vuln_name in type_entry.get('vulnerable_to', []):
            attacking_type = map_type_name(vuln_name)
            matchup_rows.append({
                'attacking_type': attacking_type,
                'defending_type': project_name,
                'multiplier': 2.0,
            })

        # resistant_to：防守方抵抗这些属性 → 攻击方被防守方抵抗
        for resist_name in type_entry.get('resistant_to', []):
            attacking_type = map_type_name(resist_name)
            matchup_rows.append({
                'attacking_type': attacking_type,
                'defending_type': project_name,
                'multiplier': 0.5,
            })

    # 写入 types 表
    for row in types_rows:
        cur.execute(
            'INSERT INTO types (id, name_en, name_zh, color) VALUES (?, ?, ?, ?)',
            (row['id'], row['name_en'], row['name_zh'], row['color']),
        )
    log.info('导入 types 表: %d 行', len(types_rows))

    # 写入 type_matchups 表
    for row in matchup_rows:
        cur.execute(
            'INSERT INTO type_matchups (attacking_type, defending_type, multiplier) VALUES (?, ?, ?)',
            (row['attacking_type'], row['defending_type'], row['multiplier']),
        )
    log.info('导入 type_matchups 表: %d 行', len(matchup_rows))


# ──────────────────────────────────────────
# 主函数
# ──────────────────────────────────────────

def main():
    start_time = time.time()
    log.info('=' * 60)
    log.info('pak-public-kit 数据补充与修复脚本（阶段 1-2）')
    log.info('数据库: %s', DB_PATH)
    log.info('数据源: %s', PAK_DATA_DIR)
    log.info('=' * 60)

    if not os.path.exists(DB_PATH):
        log.error('数据库文件不存在: %s', DB_PATH)
        sys.exit(1)

    conn = sqlite3.connect(DB_PATH)
    conn.execute('PRAGMA foreign_keys = OFF')  # 批量操作时关闭外键检查

    try:
        conn.execute('BEGIN')
        phase1_clean_traits_from_skills(conn)
        phase2_import_types(conn)
        conn.commit()
        log.info('阶段 1-2 全部完成，已提交事务')
    except Exception as e:
        conn.rollback()
        log.error('执行失败，已回滚: %s', e)
        raise
    finally:
        conn.close()

    elapsed = time.time() - start_time
    log.info('总耗时: %.1f 秒', elapsed)


if __name__ == '__main__':
    main()
