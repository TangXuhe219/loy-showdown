"""共鸣魔法数据导入脚本（v55 新增）。

数据源（pak-public-kit）：
  - BAG_ITEM_CONF.json：道具配置（name/description/player_skill_id/sort_id/is_release）
  - PLAYER_MAGIC_CONF.json：战斗数值（battle_use_time/round）
  - SKILL_CONF.json：技能详细（target_blood_limit）

产出：
  1. 写入 SQLite resonance_magics 表（7 条，INSERT OR REPLACE，单事务）
  2. 拷贝 7 个图标 webp 到 assets/icons/resonance_magics/{skill_id}.webp
  3. 生成 assets/seed_data/resonance_magics.json（供种子数据包分发）
  4. 更新 assets/seed_data/manifest.json 的 files 数组（追加条目）

设计原则：
  - 单事务执行，异常自动回滚
  - 幂等（INSERT OR REPLACE，可重复执行）
  - is_released 字段按实际线上状态校准（非 pak is_release 旧快照）
  - 描述覆盖机制：光合治愈使用最新版描述（取消血脉限制）
  - 遵循 codereview.md 数据安全规范：红线字段（pokedex_no/pet_name/form_name）不涉及

使用：
  python tools/import_resonance_magics.py
"""
import hashlib
import json
import logging
import os
import shutil
import sqlite3
import sys
import time

# ──────────────────────────────────────────
# 路径配置
# ──────────────────────────────────────────
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(PROJECT_ROOT, '.dev_data', 'loy_showdown.sqlite')
PAK_DATA_DIR = os.path.join(
    PROJECT_ROOT,
    'temp_references', 'github_references', 'pak-public-kit', 'output', 'data',
)
PAK_ICON_DIR = os.path.join(
    PROJECT_ROOT,
    'temp_references', 'github_references', 'pak-public-kit', 'output',
    'assets', 'webp', 'Game', 'NewRoco', 'Modules', 'System', 'Common', 'Icon', 'Item190',
)
ICONS_TARGET_DIR = os.path.join(PROJECT_ROOT, 'assets', 'icons', 'resonance_magics')
SEED_DATA_DIR = os.path.join(PROJECT_ROOT, 'assets', 'seed_data')
MANIFEST_PATH = os.path.join(SEED_DATA_DIR, 'manifest.json')

# ──────────────────────────────────────────
# 日志配置（遵循规则 19-20 日志规范）
# ──────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
)
log = logging.getLogger(__name__)

# ──────────────────────────────────────────
# 数据覆盖配置
# ──────────────────────────────────────────

# 描述覆盖：pak 旧版描述滞后，以最新版为准。
# key = item_id, value = 最新描述
DESCRIPTION_OVERRIDES = {
    104001: '对任意血脉精灵使用，恢复精灵50%生命。',  # 最新版取消血脉限制（pak 旧版"对草系或草血脉"已废弃）
    # 其余魔法使用 pak 原描述（如有后续更新在此追加）
}

# 备注覆盖：特殊说明
NOTES_OVERRIDES = {
    104005: 'PVP 不生效，仅 PVE 可用',  # 遁逃术
}

# is_released 校准：实际线上状态（非 pak is_release 旧快照）
# 104001 光合治愈 / 104002 愿力强化 / 104007 进化之力 = 已上线
RELEASED_ITEM_IDS = {104001, 104002, 104007}

# target_blood_limit 强制置 NULL 的 item_id（取消血脉限制的魔法）
# 光合治愈最新版不限制血脉
NULL_BLOOD_LIMIT_ITEM_IDS = {104001}

# 白名单：只导入规范定义的 7 个有效共鸣魔法（主版本）。
#
# pak BAG_ITEM_CONF 中 type=7 && lable_type=6 && type_desc='共鸣魔法'
# 匹配出 32 条，包含大量变体（104011-104033，同名不同 skill_id 的等级变体）
# 和 PVE 专用魔法（104009 唤名 / 104010 召唤亚瑟）。图鉴系统只需主版本。
#
# 后续新增共鸣魔法时，在此处添加 item_id 并重新运行脚本生成种子数据。
# 已入库魔法上线只需 UPDATE is_released=1（无需改脚本）。
INCLUDED_ITEM_IDS = {104001, 104002, 104003, 104004, 104005, 104006, 104007}


# ──────────────────────────────────────────
# 工具函数
# ──────────────────────────────────────────

def load_json(path):
    """加载 JSON 文件。"""
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def compute_sha256(path):
    """计算文件 sha256（用于 manifest.json 校验）。"""
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(8192), b''):
            h.update(chunk)
    return h.hexdigest()


def extract_roco_rows(data):
    """从 pak JSON 提取 RocoDataRows 字典。

    pak 配置文件统一结构：{"RocoDataRows": {"id": {...}, ...}}
    """
    rows = data.get('RocoDataRows', {})
    if not rows:
        log.warning('RocoDataRows 为空或缺失')
    return rows


# ──────────────────────────────────────────
# 阶段 1：读取并合并三个数据源
# ──────────────────────────────────────────

def build_resonance_magic_records():
    """从三个 pak 配置文件合并构建共鸣魔法记录列表。

    返回：list[dict]，每个 dict 含 resonance_magics 表的所有字段。
    """
    log.info('=' * 60)
    log.info('阶段 1：读取 pak 数据源')
    log.info('=' * 60)

    # 1. BAG_ITEM_CONF.json — 道具配置（核心）
    bag_path = os.path.join(PAK_DATA_DIR, 'BinData', 'BAG_ITEM_CONF.json')
    bag_rows = extract_roco_rows(load_json(bag_path))
    log.info('BAG_ITEM_CONF.json 总条目: %d', len(bag_rows))

    # 筛选共鸣魔法条目：type=7 && lable_type=6 && type_desc='共鸣魔法' && 在白名单内
    # 白名单过滤变体版本（104011-104033）和 PVE 专用魔法（104009/104010）
    magic_items = {}
    for item_id_str, item in bag_rows.items():
        item_id = int(item_id_str)
        if item_id not in INCLUDED_ITEM_IDS:
            continue
        if (item.get('type') == 7
                and item.get('lable_type') == 6
                and item.get('type_desc') == '共鸣魔法'):
            magic_items[item_id] = item
        else:
            log.warning('白名单 item_id=%d 不满足筛选条件，跳过', item_id)
    log.info('筛选共鸣魔法条目: %d', len(magic_items))

    # 2. PLAYER_MAGIC_CONF.json — 战斗数值（maxUses / cooldown）
    pm_path = os.path.join(PAK_DATA_DIR, 'BinData', 'PLAYER_MAGIC_CONF.json')
    pm_rows = extract_roco_rows(load_json(pm_path))
    # 按 player_magic_id 索引（PLAYER_MAGIC_CONF 的 id 字段）
    pm_by_id = {int(k): v for k, v in pm_rows.items()}
    log.info('PLAYER_MAGIC_CONF.json 总条目: %d', len(pm_by_id))

    # 3. SKILL_CONF.json — 技能详细（target_blood_limit）
    skill_path = os.path.join(PAK_DATA_DIR, 'BinData', 'SKILL_CONF.json')
    skill_rows = extract_roco_rows(load_json(skill_path))
    # 按 skill_id 索引
    skill_by_id = {int(k): v for k, v in skill_rows.items()}
    log.info('SKILL_CONF.json 总条目: %d', len(skill_by_id))

    # 合并三个数据源
    records = []
    for item_id in sorted(magic_items.keys()):
        item = magic_items[item_id]
        player_magic_id = item.get('player_skill_id')
        if player_magic_id is None:
            log.warning('item_id=%d 无 player_skill_id，跳过', item_id)
            continue

        # 从 PLAYER_MAGIC_CONF 获取战斗数值
        pm = pm_by_id.get(player_magic_id)
        if pm is None:
            log.warning('item_id=%d player_magic_id=%d 在 PLAYER_MAGIC_CONF 中未找到',
                        item_id, player_magic_id)
            max_uses = 1
            cooldown = 0
            skill_id = None
        else:
            max_uses = pm.get('battle_use_time', 1)
            # round 字段缺省时为 0（无冷却）
            cooldown = pm.get('round', 0) or 0
            skill_id = pm.get('skill_id')

        # 从 SKILL_CONF 获取血脉限制
        target_blood_limit = None
        # 修复（2026-07-29）：原判断条件 `skill_id in NULL_BLOOD_LIMIT_ITEM_IDS`
        # 用错了变量——NULL_BLOOD_LIMIT_ITEM_IDS 存的是 item_id（104001），
        # 而 skill_id 是 7010010，条件永远不满足，导致光合治愈的
        # target_blood_limit 未被置 NULL，仍保留 pak 旧值 [2]（草血脉）。
        # 改为用 item_id 判断。
        if item_id in NULL_BLOOD_LIMIT_ITEM_IDS:
            # 光合治愈最新版取消血脉限制
            target_blood_limit = None
            log.info('item_id=%d (%s) 强制取消血脉限制（最新版）', item_id, item.get('name'))
        elif skill_id is not None:
            skill = skill_by_id.get(skill_id)
            if skill is not None:
                tbl = skill.get('target_blood_limit')
                if tbl:  # 非空列表
                    target_blood_limit = json.dumps(tbl, ensure_ascii=False)

        # 描述覆盖
        name = item.get('name', '')
        description = DESCRIPTION_OVERRIDES.get(item_id, item.get('description', ''))

        # 备注
        notes = NOTES_OVERRIDES.get(item_id)

        # is_released 校准
        is_released = 1 if item_id in RELEASED_ITEM_IDS else 0

        # sort_id
        sort_order = item.get('sort_id', 0)

        # icon_local_path（图标按 skill_id 命名）
        icon_local_path = 'icons/resonance_magics/{0}.webp'.format(skill_id) if skill_id else None

        record = {
            'item_id': item_id,
            'player_magic_id': player_magic_id,
            'skill_id': skill_id,
            'name': name,
            'description': description,
            'max_uses': max_uses,
            'cooldown': cooldown,
            'is_released': is_released,
            'sort_order': sort_order,
            'target_blood_limit': target_blood_limit,
            'icon_local_path': icon_local_path,
            'notes': notes,
        }
        records.append(record)
        log.info('  - item_id=%d name=%s skill_id=%s released=%d uses=%d cd=%d',
                 item_id, name, skill_id, is_released, max_uses, cooldown)

    log.info('合并完成，共 %d 条共鸣魔法记录', len(records))
    return records


# ──────────────────────────────────────────
# 阶段 2：拷贝图标资源
# ──────────────────────────────────────────

def copy_icons(records):
    """拷贝 7 个共鸣魔法图标到 assets/icons/resonance_magics/。

    图标按 skill_id 命名（如 7010010.webp），与游戏 SkillIconIndex 一致。
    已存在的文件跳过（文件大小 > 0 判断，遵循 codereview.md 4.3 资源下载规范）。
    """
    log.info('=' * 60)
    log.info('阶段 2：拷贝图标资源')
    log.info('=' * 60)

    os.makedirs(ICONS_TARGET_DIR, exist_ok=True)
    copied = 0
    skipped = 0
    for record in records:
        skill_id = record['skill_id']
        if skill_id is None:
            log.warning('item_id=%d 无 skill_id，跳过图标拷贝', record['item_id'])
            continue
        src = os.path.join(PAK_ICON_DIR, '{0}.webp'.format(skill_id))
        dst = os.path.join(ICONS_TARGET_DIR, '{0}.webp'.format(skill_id))
        if not os.path.exists(src):
            log.warning('源图标不存在: %s', src)
            continue
        # 已存在且大小 > 0 则跳过（遵循资源下载规范）
        if os.path.exists(dst) and os.path.getsize(dst) > 0:
            log.info('  跳过已存在: %s', os.path.basename(dst))
            skipped += 1
            continue
        shutil.copy2(src, dst)
        log.info('  拷贝: %s → %s', os.path.basename(src), dst)
        copied += 1
    log.info('图标拷贝完成: 拷贝=%d 跳过=%d', copied, skipped)


# ──────────────────────────────────────────
# 阶段 3：写入数据库（单事务）
# ──────────────────────────────────────────

def write_to_db(records):
    """单事务写入 resonance_magics 表（INSERT OR REPLACE，幂等）。

    遵循 codereview.md 4.2 数据安全规范：
    - 单事务执行，异常 ROLLBACK
    - INSERT OR REPLACE 幂等
    """
    log.info('=' * 60)
    log.info('阶段 3：写入数据库')
    log.info('=' * 60)

    if not os.path.exists(DB_PATH):
        log.error('数据库不存在: %s', DB_PATH)
        sys.exit(1)

    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute('BEGIN')
        # 全量覆盖：先清空旧数据，再写入新数据。
        # 确保幂等——重复运行不会残留旧变体（如之前误导入的 104011-104033）。
        conn.execute('DELETE FROM resonance_magics')
        now = int(time.time())
        success_count = 0
        for record in records:
            conn.execute(
                '''INSERT OR REPLACE INTO resonance_magics
                   (item_id, player_magic_id, skill_id, name, description,
                    max_uses, cooldown, is_released, sort_order,
                    target_blood_limit, icon_local_path, notes,
                    created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                (
                    record['item_id'],
                    record['player_magic_id'],
                    record['skill_id'],
                    record['name'],
                    record['description'],
                    record['max_uses'],
                    record['cooldown'],
                    record['is_released'],
                    record['sort_order'],
                    record['target_blood_limit'],
                    record['icon_local_path'],
                    record['notes'],
                    now,
                    now,
                ),
            )
            success_count += 1
        conn.commit()
        log.info('数据库写入成功: %d 条记录（事务已提交）', success_count)

        # 验证写入结果
        cur = conn.execute('SELECT COUNT(*) FROM resonance_magics')
        total = cur.fetchone()[0]
        cur = conn.execute('SELECT COUNT(*) FROM resonance_magics WHERE is_released=1')
        released = cur.fetchone()[0]
        log.info('验证: 总数=%d 已上线=%d', total, released)
    except Exception as e:
        conn.rollback()
        log.error('数据库写入失败，事务已回滚: %s', e)
        raise
    finally:
        conn.close()


# ──────────────────────────────────────────
# 阶段 4：生成种子数据 JSON + 更新 manifest
# ──────────────────────────────────────────

def generate_seed_data(records):
    """生成 assets/seed_data/resonance_magics.json + 更新 manifest.json。

    种子数据 JSON 结构与 packet_importer 期望一致：
    {"resonance_magics": [record1, record2, ...]}
    （key 为表名，value 为记录列表，与 pets.json/skills.json 格式对称）
    """
    log.info('=' * 60)
    log.info('阶段 4：生成种子数据 + 更新 manifest')
    log.info('=' * 60)

    os.makedirs(SEED_DATA_DIR, exist_ok=True)

    # 1. 生成 resonance_magics.json
    seed_path = os.path.join(SEED_DATA_DIR, 'resonance_magics.json')
    # 种子数据不含 created_at/updated_at（由客户端导入时填充）
    seed_records = []
    for r in records:
        seed_records.append({
            'item_id': r['item_id'],
            'player_magic_id': r['player_magic_id'],
            'skill_id': r['skill_id'],
            'name': r['name'],
            'description': r['description'],
            'max_uses': r['max_uses'],
            'cooldown': r['cooldown'],
            'is_released': r['is_released'],
            'sort_order': r['sort_order'],
            'target_blood_limit': r['target_blood_limit'],
            'icon_local_path': r['icon_local_path'],
            'notes': r['notes'],
        })
    seed_data = {'resonance_magics': seed_records}
    with open(seed_path, 'w', encoding='utf-8') as f:
        json.dump(seed_data, f, ensure_ascii=False, indent=2)
    log.info('生成种子数据: %s (%d 条)', seed_path, len(seed_records))

    # 2. 更新 manifest.json（追加 files 条目）
    if os.path.exists(MANIFEST_PATH):
        with open(MANIFEST_PATH, 'r', encoding='utf-8') as f:
            manifest = json.load(f)
    else:
        log.warning('manifest.json 不存在，创建最小化 manifest')
        manifest = {'files': []}

    files = manifest.get('files', [])
    sha256 = compute_sha256(seed_path)
    size = os.path.getsize(seed_path)

    # 移除已存在的 resonance_magics.json 条目（幂等）
    files = [f for f in files if f.get('path') != 'resonance_magics.json']
    # 追加新条目
    files.append({
        'path': 'resonance_magics.json',
        'sha256': sha256,
        'size': size,
        'category': 'data',
    })
    manifest['files'] = files

    with open(MANIFEST_PATH, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    log.info('更新 manifest.json: 追加 resonance_magics.json (sha256=%s, size=%d)',
             sha256[:16] + '...', size)


# ──────────────────────────────────────────
# 主流程
# ──────────────────────────────────────────

def main():
    start_time = time.time()
    log.info('#' * 60)
    log.info('# 共鸣魔法数据导入脚本启动')
    log.info('# DB: %s', DB_PATH)
    log.info('#' * 60)

    try:
        records = build_resonance_magic_records()
        if len(records) != 7:
            log.warning('预期 7 条共鸣魔法，实际 %d 条，请检查数据源', len(records))
        copy_icons(records)
        write_to_db(records)
        generate_seed_data(records)

        elapsed = time.time() - start_time
        log.info('#' * 60)
        log.info('# 导入完成！总耗时: %.2fs', elapsed)
        log.info('# 共鸣魔法: %d 条 | 图标: 7 个 | 种子数据: 已生成', len(records))
        log.info('# 已上线: 光合治愈/愿力强化/进化之力')
        log.info('# 后续上线: UPDATE resonance_magics SET is_released=1 WHERE item_id=...')
        log.info('#' * 60)
    except Exception as e:
        elapsed = time.time() - start_time
        log.error('#' * 60)
        log.error('# 导入失败！耗时: %.2s', elapsed)
        log.error('# 错误: %s', e)
        log.error('#' * 60)
        sys.exit(1)


if __name__ == '__main__':
    main()
