"""pak-public-kit 数据补充脚本（阶段 5-7：技能补充 + 血脉索引 + 道具导出）。

阶段 5：补充技能数据
  - 从 moves.json + SkillIconIndex.json 补充缺失的技能到 skills 表
  - 同步更新 game_skill_id_maps

阶段 6：血脉技能索引
  - 从 bloodline_index.json 导出为 JSON 文件，供后续使用

阶段 7：导出道具数据
  - items.json + magic_items.json 导出为 assets/seed_data/items.json

设计原则：
- 单事务执行，异常自动回滚
- 红线字段不修改
- 属性变化视为假数据（不更新现有技能属性）
"""
import hashlib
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
SEED_DATA_DIR = 'assets/seed_data'

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
)
log = logging.getLogger(__name__)


def compute_skill_uid(name, skill_type, category):
    hash_input = '%s|%s|%s' % (name or '', skill_type or '', category or '')
    return hashlib.sha256(hash_input.encode('utf-8')).hexdigest()[:16]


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
# 阶段 5：补充技能数据
# ──────────────────────────────────────────

def phase5_supplement_skills(conn):
    """从 moves.json + SkillIconIndex.json 补充缺失的技能。

    技能识别规则：
    - ID 以 7 开头的是技能（70xxx/71xxx/72xxx/73xxx/77xxx/78xxx/79xxx）
    - moves.json 包含 533 个技能的完整数据
    - SkillIconIndex.json 包含技能的图标和描述索引

    插入逻辑：
    - 计算 skill_uid = SHA-256(name|type|category)[:16]
    - 通过 game_skill_id 去重
    - 只新增，不更新现有技能（红线规则）
    """
    cur = conn.cursor()
    log.info('=' * 60)
    log.info('阶段 5：补充技能数据')
    log.info('=' * 60)

    moves_path = os.path.join(PAK_DATA_DIR, 'moves.json')
    moves = load_json(moves_path)
    log.info('moves.json 技能数: %d', len(moves))

    # 构建 SkillIconIndex 索引（用于补充 description/icon）
    skill_idx_path = os.path.join(PAK_DATA_DIR, 'SkillIconIndex.json')
    skill_idx = load_json(skill_idx_path)
    idx_by_id = {entry['id']: entry for entry in skill_idx}
    log.info('SkillIconIndex.json 条目数: %d', len(skill_idx))

    # 获取数据库现有 game_skill_id
    cur.execute('SELECT game_skill_id FROM skills WHERE game_skill_id IS NOT NULL')
    existing_game_ids = set(row[0] for row in cur.fetchall())
    log.info('数据库现有技能数: %d', len(existing_game_ids))

    # 筛选需要新增的技能（7 开头且不在数据库中）
    new_skills = []
    for move in moves:
        move_id = move['id']
        if move_id in existing_game_ids:
            continue
        # 只处理 7 开头的技能
        if not str(move_id).startswith('7'):
            continue
        new_skills.append(move)

    log.info('待新增技能数: %d', len(new_skills))

    if not new_skills:
        log.info('无新增技能，跳过')
        return

    inserted = 0
    skipped = 0
    errors = []

    for move in new_skills:
        move_id = move['id']
        move_type_raw = move.get('move_type', {})
        if isinstance(move_type_raw, dict):
            move_type_name = move_type_raw.get('name', 'Normal')
        else:
            move_type_name = move_type_raw or 'Normal'
        move_type = map_type_name(move_type_name)
        category = map_move_category(move.get('move_category', 'Status'))

        # 从 SkillIconIndex 补充信息
        idx_entry = idx_by_id.get(move_id, {})
        description = idx_entry.get('description', move.get('description', ''))
        icon_id = idx_entry.get('icon_id')

        # 技能名称（中文优先）
        zh_name = move.get('localized', {}).get('zh', {}).get('name', '')
        name = zh_name or move.get('name', '')

        if not name:
            skipped += 1
            continue

        skill_uid = compute_skill_uid(name, move_type, category)

        # 基础能耗
        cost_base = move.get('energy_cost', 0)
        priority = move.get('priority', 0)
        max_hits = move.get('max_hits')

        # 威力信息
        power_value = None
        power_type = None
        if move.get('damage_class') == 'Physical':
            power_type = 'physical'
            power_value = move.get('power', 0) or 0
        elif move.get('damage_class') == 'Magic':
            power_type = 'magical'
            power_value = move.get('power', 0) or 0

        # 检查是否已存在同名技能（通过 skill_uid）
        cur.execute('SELECT skill_uid FROM skills WHERE skill_uid = ?', (skill_uid,))
        if cur.fetchone():
            skipped += 1
            continue

        try:
            cur.execute("""
                INSERT INTO skills (
                    game_skill_id, skill_uid, name, type, category,
                    cost_base, power_type, power_value, description,
                    priority, max_hits
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                move_id, skill_uid, name, move_type, category,
                cost_base, power_type, power_value, description,
                priority, max_hits,
            ))
            inserted += 1

            # 更新 game_skill_id_maps
            cur.execute(
                'INSERT OR IGNORE INTO game_skill_id_maps (game_skill_id, local_skill_uid) VALUES (?, ?)',
                (move_id, skill_uid),
            )
        except Exception as e:
            errors.append('技能 %s (%s): %s' % (name, move_id, e))

    log.info('新增技能: %d，跳过: %d', inserted, skipped)
    if errors:
        log.warning('错误: %d 个', len(errors))
        for e in errors[:10]:
            log.warning('  %s', e)

    # 验证
    cur.execute('SELECT COUNT(*) FROM skills')
    total = cur.fetchone()[0]
    log.info('skills 表总数: %d', total)

    cur.execute('SELECT COUNT(*) FROM game_skill_id_maps')
    map_total = cur.fetchone()[0]
    log.info('game_skill_id_maps 总数: %d', map_total)


# ──────────────────────────────────────────
# 阶段 6：血脉技能索引导出
# ──────────────────────────────────────────

def phase6_export_bloodline():
    """从 bloodline_index.json 导出血脉技能索引。"""
    log.info('=' * 60)
    log.info('阶段 6：导出血脉技能索引')
    log.info('=' * 60)

    src_path = os.path.join(PAK_DATA_DIR, 'bloodline_index.json')
    if not os.path.exists(src_path):
        log.warning('bloodline_index.json 不存在，跳过')
        return

    data = load_json(src_path)
    log.info('血脉精灵数: %d', len(data))

    # 统计血脉技能总数
    total_bloodline = 0
    for entry in data:
        moves = entry.get('bloodline_moves', [])
        total_bloodline += len(moves)
    log.info('血脉技能总数: %d', total_bloodline)

    # 导出到 seed_data 目录
    dst_path = os.path.join(SEED_DATA_DIR, 'bloodline_index.json')
    os.makedirs(SEED_DATA_DIR, exist_ok=True)

    with open(dst_path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    log.info('已导出到: %s', dst_path)


# ──────────────────────────────────────────
# 阶段 7：导出道具数据
# ──────────────────────────────────────────

def phase7_export_items():
    """导出道具数据为 JSON 文件。"""
    log.info('=' * 60)
    log.info('阶段 7：导出道具数据')
    log.info('=' * 60)

    items_path = os.path.join(PAK_DATA_DIR, 'items.json')
    magic_items_path = os.path.join(PAK_DATA_DIR, 'magic_items.json')

    result = {}

    if os.path.exists(items_path):
        items = load_json(items_path)
        log.info('items.json 道具数: %d', len(items))
        result['items'] = items
    else:
        log.warning('items.json 不存在')
        result['items'] = []

    if os.path.exists(magic_items_path):
        magic_items = load_json(magic_items_path)
        log.info('magic_items.json 魔法道具数: %d', len(magic_items))
        result['magic_items'] = magic_items
    else:
        log.warning('magic_items.json 不存在')
        result['magic_items'] = []

    dst_path = os.path.join(SEED_DATA_DIR, 'items.json')
    os.makedirs(SEED_DATA_DIR, exist_ok=True)

    with open(dst_path, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    log.info('已导出到: %s', dst_path)


# ──────────────────────────────────────────
# 主函数
# ──────────────────────────────────────────

def main():
    start_time = time.time()
    log.info('=' * 60)
    log.info('pak-public-kit 数据补充脚本（阶段 5-7）')
    log.info('=' * 60)

    conn = sqlite3.connect(DB_PATH)
    conn.execute('PRAGMA foreign_keys = OFF')

    try:
        conn.execute('BEGIN')
        phase5_supplement_skills(conn)
        conn.commit()
        log.info('阶段 5 完成，已提交事务')
    except Exception as e:
        conn.rollback()
        log.error('阶段 5 执行失败，已回滚: %s', e)
        import traceback
        traceback.print_exc()
        raise
    finally:
        conn.close()

    # 阶段 6-7 是文件导出，不需要事务
    phase6_export_bloodline()
    phase7_export_items()

    elapsed = time.time() - start_time
    log.info('总耗时: %.1f 秒', elapsed)


if __name__ == '__main__':
    main()
