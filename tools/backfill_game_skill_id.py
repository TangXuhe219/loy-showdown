"""回填 game_skill_id_maps 映射表。

从多个数据源读取游戏技能 ID → 技能名称映射，
按技能名称匹配本地数据库的 skills 表，写入 game_skill_id_maps 映射表。

数据源优先级（后者补全前者缺失的 ID）：
1. skill_map.json（rocom-helper，主源，字段最丰富但覆盖不全）
2. SKILL_CONF.json（rocom.aoe.top，补全源，覆盖最全）
3. moves.json（pak-public-kit，备用补全源，覆盖部分新技能）

**⚠️ ID 体系冲突检测（重要）**：
不同数据源可能使用不同的 game_skill_id 体系。例如：
- skill_map.json (rocom-helper): ID 7150300 = "羽化加速"
- moves.json (pak-public-kit):   ID 7150300 = "风矢"
同一 ID 对应不同技能名，如果混用会导致 game_skill_id_maps 出现错误映射，
进而导致阵容码导出时 findGameSkillIdByLocal() 返回错误的 ID。

检测方式：以主数据源（skill_map.json）为权威，构建 id_to_name 映射。
合并后续数据源时，如果 ID 已在主数据源中存在且名字不同，跳过该 ID 并记录警告。

设计原则：
- **写入独立的映射表** game_skill_id_maps，不修改 skills 表任何字段
- 一个本地技能可对应多个游戏技能 ID（一对多，处理重名技能）
- **ID 体系冲突检测**：防止不同数据源的 ID 混用污染映射表
- 全程单一事务，异常自动回滚
- 支持 --dry-run 模式预览
- 支持 --force 模式清空映射表后重新导入
- 详细的日志记录：控制台 + tools/backfill_game_skill_id.log

前置条件：
1. 数据库已迁移到 schema v7+（game_skill_id_maps 表已创建）
2. 至少一个数据源文件存在

用法：
    python tools/backfill_game_skill_id.py [--db DB_PATH] [--dry-run] [--force]
"""

import argparse
import json
import logging
import os
import sqlite3
import sys
import time
import unicodedata
from datetime import datetime


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB_PROJECT = os.path.join(_PROJECT_ROOT, '.dev_data', 'loy_showdown.sqlite')

# 统一使用权威开发库（.dev_data/）作为数据源。
# 与 update_and_download.py / export_db_to_packet.py 等所有 Python 脚本保持一致，
# 遵循"单一数据源"原则：所有脚本操作同一份种子库，避免种子库与运行时库不同步。
# App 运行时数据库（AppData）通过 _copySeedDatabase() 首次启动时从种子库复制，
# 或通过导入数据包更新。
DEFAULT_DB = DEFAULT_DB_PROJECT

# skill_map.json 默认路径（主源，rocom-helper）
DEFAULT_SKILL_MAP = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'temp_references', 'github_references', 'rocom-helper',
    'data', 'game', 'skill_map.json',
)

# SKILL_CONF.json 默认路径（补全源，rocom.aoe.top）
DEFAULT_SKILL_CONF = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'temp_references', 'github_references', 'rocom.aoe.top',
    'public', 'data', 'tables', 'SKILL_CONF.json',
)

# moves.json 默认路径（备用补全源，pak-public-kit）
# 包含游戏数据提取的招式数据，覆盖部分 skill_map.json 缺失的新技能
DEFAULT_MOVES_JSON = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'temp_references', 'github_references', 'pak-public-kit',
    'output', 'data', 'moves.json',
)

LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    'backfill_game_skill_id.log',
)


def strip_zero_width(text: str) -> str:
    """移除零宽字符，避免同名字符串因隐藏字符导致匹配失败。"""
    return ''.join(ch for ch in text if unicodedata.category(ch) != 'Cf')


def normalize_skill_name(text: str) -> str:
    """技能名归一化。

    处理全角/半角、零宽字符和首尾空白差异，尽量把“语义相同但编码不同”的
    技能名折叠为同一键。
    """
    normalized = unicodedata.normalize('NFKC', text)
    normalized = strip_zero_width(normalized)
    return normalized.strip()


def is_reasonable_skill_name_candidate(text: str) -> bool:
    """判断字段值是否像一个技能名称，而不是描述文本。

    SKILL_CONF 中部分技能标题落在 desc / flavor_text，而非 name。
    这里使用保守启发式：仅接受长度较短、且不含明显整句标点的字段。
    """
    normalized = normalize_skill_name(text)
    if not normalized or len(normalized) > 20:
        return False
    blocked_marks = ('，', '。', '；', ';', '：', ':', '\n', '\r', '\t')
    return not any(mark in normalized for mark in blocked_marks)


def extract_name_candidates(entry: dict) -> list[str]:
    """从上游技能条目中提取可能的技能名称字段。"""
    candidates: list[str] = []
    for field in ('name', 'desc', 'flavor_text'):
        value = entry.get(field)
        if not isinstance(value, str):
            continue
        if not is_reasonable_skill_name_candidate(value):
            continue
        normalized = normalize_skill_name(value)
        if normalized not in candidates:
            candidates.append(normalized)
    return candidates


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：同时输出到控制台和文件（追加模式）。"""
    logger = logging.getLogger('backfill_game_skill_id')
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()

    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setLevel(logging.DEBUG if verbose else logging.INFO)
    console_handler.setFormatter(fmt)
    logger.addHandler(console_handler)

    try:
        file_handler = logging.FileHandler(LOG_PATH, encoding='utf-8')
        file_handler.setLevel(logging.DEBUG)
        file_handler.setFormatter(fmt)
        logger.addHandler(file_handler)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {LOG_PATH}: {e}，仅输出到控制台')

    return logger


# ══════════════════════════════════════════════════════════════
# 数据加载
# ══════════════════════════════════════════════════════════════

def _merge_into_name_to_ids(
    name_to_ids: dict[str, list[int]],
    new_entries: dict[str, list[int]],
    source_name: str,
    logger: logging.Logger,
    existing_id_to_name: dict[int, str] | None = None,
) -> tuple[int, int]:
    """将新数据源的条目合并到 name_to_ids，仅补全缺失的游戏技能 ID。

    **ID 体系冲突检测**（防止不同数据源混用）：
    不同数据源（skill_map.json vs pak-public-kit moves.json）可能使用
    完全不同的 ID 体系——同一 game_skill_id 对应不同技能名。
    如果不检测，合并后同一 ID 会被映射到多个不同名字，
    回填时会导致 game_skill_id_maps 出现错误的映射。

    检测策略：
    - existing_id_to_name 是主数据源（skill_map.json）的 ID→名字映射
    - 合并后续数据源时，如果 game_skill_id 已在主数据源中存在且名字不同，
      跳过该 ID 并记录警告（以主数据源为准）
    - existing_id_to_name 为 None 时，不进行冲突检测（向后兼容）

    Returns:
        (新增名称数, 新增游戏 ID 数)
    """
    added_names = 0
    added_ids = 0
    skipped_conflict = 0

    for skill_name, game_ids in new_entries.items():
        # ID 体系冲突检测：检查每个 game_skill_id 是否已在主数据源中存在
        if existing_id_to_name is not None:
            filtered_ids = []
            for gid in game_ids:
                if gid in existing_id_to_name:
                    primary_name = existing_id_to_name[gid]
                    if primary_name != skill_name:
                        # ID 冲突：主数据源中该 ID 对应不同名字，跳过
                        logger.warning(
                            f'ID 冲突: game_skill_id={gid} '
                            f'在主数据源中为 "{primary_name}"，'
                            f'在 {source_name} 中为 "{skill_name}"，'
                            f'跳过 {source_name} 的该 ID（以主数据源为准）'
                        )
                        skipped_conflict += 1
                        continue
                    # 名字一致，允许合并（不会重复添加，因为下面会检查 existing_ids）
                    filtered_ids.append(gid)
                else:
                    # 主数据源中没有该 ID，允许合并
                    filtered_ids.append(gid)
            game_ids = filtered_ids

        if not game_ids:
            continue

        if skill_name not in name_to_ids:
            name_to_ids[skill_name] = list(game_ids)
            added_names += 1
            added_ids += len(game_ids)
            # 更新 existing_id_to_name（用于后续数据源的冲突检测）
            if existing_id_to_name is not None:
                for gid in game_ids:
                    if gid not in existing_id_to_name:
                        existing_id_to_name[gid] = skill_name
        else:
            existing_ids = set(name_to_ids[skill_name])
            for gid in game_ids:
                if gid not in existing_ids:
                    name_to_ids[skill_name].append(gid)
                    existing_ids.add(gid)
                    added_ids += 1
                    if existing_id_to_name is not None:
                        if gid not in existing_id_to_name:
                            existing_id_to_name[gid] = skill_name

    log_msg = (
        f'从 {source_name} 补全了 {added_names} 个新名称、'
        f'{added_ids} 个新游戏技能 ID'
    )
    if skipped_conflict > 0:
        log_msg += f'，跳过 {skipped_conflict} 个 ID 冲突'
    logger.info(log_msg)
    return added_names, added_ids


def load_skill_map(path: str, logger: logging.Logger) -> dict[str, list[int]]:
    """从 skill_map.json 加载 {技能名称: [游戏技能ID列表]} 映射。

    skill_map.json 结构：
    {
      "200000": {"id": 200000, "name": "GM被动", ...},
      "200001": {"id": 200001, "name": "光之精灵", ...},
      ...
    }

    同名技能收集所有 ID（一对多），例如：
    - "噩梦纠缠" → [7010060, 7010061, 7010062, 7010063, 7010064, 7010065, 7010066]
    - "防御" → [7000320, 7020780]

    Returns:
        dict: {技能名称(str): [游戏技能ID(int), ...]}
    """
    if not os.path.exists(path):
        raise FileNotFoundError(f'skill_map.json 不存在: {path}')

    with open(path, 'r', encoding='utf-8') as f:
        raw = json.load(f)

    name_to_ids: dict[str, list[int]] = {}

    for _key, entry in raw.items():
        skill_id = entry.get('id')
        skill_name = entry.get('name')
        if skill_id is None or not skill_name:
            continue
        normalized_name = normalize_skill_name(skill_name)
        if not normalized_name:
            continue
        if normalized_name not in name_to_ids:
            name_to_ids[normalized_name] = []
        name_to_ids[normalized_name].append(skill_id)

    # 统计重名
    duplicate_names = {n: ids for n, ids in name_to_ids.items() if len(ids) > 1}
    total_game_ids = sum(len(ids) for ids in name_to_ids.values())
    logger.info(f'从 skill_map.json 加载了 {len(name_to_ids)} 个技能名称，共 {total_game_ids} 个游戏技能 ID')
    if duplicate_names:
        logger.info(f'其中 {len(duplicate_names)} 个名称对应多个游戏 ID（一对多）')
        for name, ids in sorted(duplicate_names.items()):
            logger.debug(f'  "{name}" → {ids}')

    return name_to_ids


def load_skill_conf(path: str, logger: logging.Logger) -> dict[str, list[int]]:
    """从 SKILL_CONF.json 加载 {技能名称: [游戏技能ID列表]} 映射。

    SKILL_CONF.json 结构：
    {
      "RocoDataRows": {
        "200000": {"id": 200000, "name": "GM被动", ...},
        ...
      }
    }

    Returns:
        dict: {技能名称(str): [游戏技能ID(int), ...]}
    """
    if not os.path.exists(path):
        logger.warning(f'SKILL_CONF.json 不存在，跳过补全: {path}')
        return {}

    with open(path, 'r', encoding='utf-8') as f:
        raw = json.load(f)

    rows = raw.get('RocoDataRows', raw)

    name_to_ids: dict[str, list[int]] = {}

    fallback_name_fields = 0
    for _key, entry in rows.items():
        skill_id = entry.get('id')
        if skill_id is None:
            continue
        candidates = extract_name_candidates(entry)
        if not candidates:
            continue
        if 'name' not in entry and candidates:
            fallback_name_fields += 1
        for candidate in candidates:
            if candidate not in name_to_ids:
                name_to_ids[candidate] = []
            name_to_ids[candidate].append(skill_id)

    total_game_ids = sum(len(ids) for ids in name_to_ids.values())
    logger.info(f'从 SKILL_CONF.json 加载了 {len(name_to_ids)} 个技能名称，共 {total_game_ids} 个游戏技能 ID')
    if fallback_name_fields:
        logger.info(f'其中 {fallback_name_fields} 条记录通过 desc/flavor_text 补提取到技能名')

    return name_to_ids


def load_moves_json(path: str, logger: logging.Logger) -> dict[str, list[int]]:
    """从 pak-public-kit 的 moves.json 加载 {技能名称: [游戏技能ID列表]} 映射。

    moves.json 结构（数组形式）：
    [
      {"id": 7000341, "name": "希望超新星", ...},
      {"id": 7000342, "name": "熵增", ...},
      ...
    ]

    该数据源覆盖部分 skill_map.json 缺失的新技能，作为备用补全源。

    Returns:
        dict: {技能名称(str): [游戏技能ID(int), ...]}
    """
    if not os.path.exists(path):
        logger.warning(f'moves.json 不存在，跳过备用补全源: {path}')
        return {}

    with open(path, 'r', encoding='utf-8') as f:
        raw = json.load(f)

    # moves.json 是数组形式，而非字典
    if isinstance(raw, dict):
        items = raw.items()
    else:
        items = enumerate(raw)

    name_to_ids: dict[str, list[int]] = {}

    for _key, entry in items:
        if not isinstance(entry, dict):
            continue
        skill_id = entry.get('id')
        skill_name = entry.get('name')
        if skill_id is None or not skill_name:
            continue
        normalized_name = normalize_skill_name(skill_name)
        if not normalized_name:
            continue
        if normalized_name not in name_to_ids:
            name_to_ids[normalized_name] = []
        name_to_ids[normalized_name].append(skill_id)

    total_game_ids = sum(len(ids) for ids in name_to_ids.values())
    logger.info(f'从 moves.json 加载了 {len(name_to_ids)} 个技能名称，共 {total_game_ids} 个游戏技能 ID')

    return name_to_ids


def load_all_skill_maps(
    skill_map_path: str,
    skill_conf_path: str,
    moves_json_path: str,
    logger: logging.Logger,
) -> dict[str, list[int]]:
    """加载所有数据源并合并，返回完整的 {技能名称: [游戏技能ID列表]} 映射。

    合并策略：
    1. skill_map.json 为主源（字段最丰富）
    2. SKILL_CONF.json 补全缺失的 ID（覆盖最全）
    3. moves.json 备用补全（覆盖部分新技能）
    后者仅补全前者缺失的 ID，不覆盖已有映射。

    **ID 体系冲突检测**：
    不同数据源可能使用不同的 game_skill_id 体系。例如：
    - skill_map.json (rocom-helper): ID 7150300 = "羽化加速"
    - moves.json (pak-public-kit):   ID 7150300 = "风矢"
    同一 ID 对应不同技能名，如果混用会导致 game_skill_id_maps 出现错误映射。

    检测方式：以主数据源（skill_map.json）为权威，构建 id_to_name 映射。
    合并后续数据源时，如果 ID 已在主数据源中存在且名字不同，跳过该 ID。
    """
    name_to_ids: dict[str, list[int]] = {}
    # 主数据源的 ID→名字映射，用于检测后续数据源的 ID 体系冲突
    id_to_name: dict[int, str] = {}

    # 1. 主源：skill_map.json
    if os.path.exists(skill_map_path):
        name_to_ids = load_skill_map(skill_map_path, logger)
        # 构建主数据源的 id_to_name 映射（用于冲突检测）
        for skill_name, game_ids in name_to_ids.items():
            for gid in game_ids:
                if gid not in id_to_name:
                    id_to_name[gid] = skill_name
        logger.info(f'主数据源 id_to_name 映射构建完成: {len(id_to_name)} 个 ID')
    else:
        logger.warning(f'skill_map.json 不存在，跳过主源: {skill_map_path}')

    # 2. 补全源：SKILL_CONF.json
    # 注意：rocom.aoe.top 的 SKILL_CONF.json 与 skill_map.json 使用同一套 ID 体系，
    # 不会触发冲突检测，但仍然传入 id_to_name 进行安全检查
    if os.path.exists(skill_conf_path):
        conf_map = load_skill_conf(skill_conf_path, logger)
        if conf_map:
            _merge_into_name_to_ids(
                name_to_ids, conf_map, 'SKILL_CONF.json', logger, id_to_name
            )
    else:
        logger.warning(f'SKILL_CONF.json 不存在，跳过补全源: {skill_conf_path}')

    # 3. 备用补全源：moves.json (pak-public-kit)
    # ⚠️ 警告：pak-public-kit 的 moves.json 使用与 skill_map.json 不同的 ID 体系！
    # 同一 game_skill_id 在两个数据源中对应不同技能名。
    # ID 冲突检测会跳过这些冲突的 ID，只合并主数据源中没有的新 ID。
    if os.path.exists(moves_json_path):
        moves_map = load_moves_json(moves_json_path, logger)
        if moves_map:
            _merge_into_name_to_ids(
                name_to_ids, moves_map, 'moves.json', logger, id_to_name
            )
    else:
        logger.warning(f'moves.json 不存在，跳过备用补全源: {moves_json_path}')

    total_game_ids = sum(len(ids) for ids in name_to_ids.values())
    logger.info(f'合并后共 {len(name_to_ids)} 个技能名称，{total_game_ids} 个游戏技能 ID')

    return name_to_ids


# ══════════════════════════════════════════════════════════════
# 数据库回填
# ══════════════════════════════════════════════════════════════

def run_backfill(db_path: str, skill_map_path: str, skill_conf_path: str,
                 moves_json_path: str,
                 logger: logging.Logger, dry_run: bool = False,
                 force: bool = False) -> dict:
    """读取多个数据源，按名称匹配 skills 表，写入 game_skill_id_maps。

    安全保证：
    - 全程单一事务，异常自动 ROLLBACK
    - 仅 INSERT game_skill_id_maps，不修改 skills 表任何字段
    - --force 时先 DELETE 映射表再导入

    Returns:
        dict: 统计信息
    """
    # 加载并合并所有数据源
    name_to_ids = load_all_skill_maps(skill_map_path, skill_conf_path, moves_json_path, logger)

    if not os.path.exists(db_path):
        raise FileNotFoundError(f'数据库文件不存在: {db_path}')

    conn = sqlite3.connect(db_path)
    conn.isolation_level = None  # 手动事务
    cur = conn.cursor()

    stats = {
        'total_db_skills': 0,
        'total_game_ids_in_map': 0,
        'matched_names': 0,
        'source_no_match_names': 0,
        'local_missing_names': 0,
        'inserted_rows': 0,
        'skipped_existing': 0,
    }

    try:
        cur.execute('BEGIN')
        logger.info('已开启数据库事务')

        # --force 模式：清空映射表
        if force:
            cur.execute('DELETE FROM game_skill_id_maps')
            logger.info('--force 模式：已清空 game_skill_id_maps 表')

        # 读取所有本地技能（id, name）
        rows = cur.execute(
            'SELECT id, name FROM skills ORDER BY id'
        ).fetchall()
        stats['total_db_skills'] = len(rows)
        logger.info(f'本地技能总数: {stats["total_db_skills"]}')

        # 构建 name → local_id 的索引
        name_to_local_id: dict[str, int] = {}
        normalized_collisions = 0
        for local_id, skill_name in rows:
            normalized_name = normalize_skill_name(skill_name)
            if not normalized_name:
                continue
            if normalized_name in name_to_local_id and name_to_local_id[normalized_name] != local_id:
                normalized_collisions += 1
                logger.warning(
                    f'归一化后存在同名本地技能，保留较小 id: '
                    f'"{skill_name}" -> {normalized_name}'
                )
                if local_id < name_to_local_id[normalized_name]:
                    name_to_local_id[normalized_name] = local_id
                continue
            name_to_local_id[normalized_name] = local_id
        if normalized_collisions:
            logger.warning(f'检测到 {normalized_collisions} 个本地技能归一化名称冲突')

        # 单独统计“本地技能在上游所有数据源中都找不到名称”的情况。
        # 这是阵容码导出警告真正关心的指标。
        local_missing_names = 0
        for _local_id, skill_name in rows:
            normalized_name = normalize_skill_name(skill_name)
            if normalized_name not in name_to_ids:
                local_missing_names += 1
        stats['local_missing_names'] = local_missing_names

        # 统计映射表中已有记录数
        existing_count = cur.execute(
            'SELECT COUNT(*) FROM game_skill_id_maps'
        ).fetchone()[0]
        logger.info(f'映射表已有记录: {existing_count} 条')

        # 逐个游戏技能 ID 写入映射表
        for skill_name, game_ids in name_to_ids.items():
            local_id = name_to_local_id.get(skill_name)
            if local_id is None:
                stats['source_no_match_names'] += 1
                logger.debug(f'  未匹配: name="{skill_name}" (游戏 ID: {game_ids})')
                continue

            stats['matched_names'] += 1
            for game_id in game_ids:
                stats['total_game_ids_in_map'] += 1

                # 检查是否已存在
                existing = cur.execute(
                    'SELECT 1 FROM game_skill_id_maps WHERE game_skill_id = ?',
                    (game_id,),
                ).fetchone()
                if existing:
                    stats['skipped_existing'] += 1
                    continue

                # 插入映射
                cur.execute(
                    'INSERT INTO game_skill_id_maps (game_skill_id, local_skill_id) VALUES (?, ?)',
                    (game_id, local_id),
                )
                stats['inserted_rows'] += 1
                logger.debug(f'  已插入: game_skill_id={game_id} → local_skill_id={local_id} ("{skill_name}")')

        # 提交或回滚
        if dry_run:
            cur.execute('ROLLBACK')
            logger.info('DRY-RUN 模式：已回滚所有更新，数据库未变更')
        else:
            cur.execute('COMMIT')
            logger.info('已提交事务，回填生效')

    except Exception:
        try:
            cur.execute('ROLLBACK')
            logger.error('发生异常，已回滚事务')
        except sqlite3.Error as rollback_err:
            logger.error(f'回滚失败: {rollback_err}')
        raise
    finally:
        conn.close()

    return stats


# ══════════════════════════════════════════════════════════════
# 前置检查
# ══════════════════════════════════════════════════════════════

def pre_check(db_path: str, skill_map_path: str, skill_conf_path: str,
              moves_json_path: str,
              logger: logging.Logger) -> bool:
    """执行前置检查，确保环境就绪。"""
    # 1. 数据库文件
    if not os.path.exists(db_path):
        logger.error(f'数据库文件不存在: {db_path}')
        return False
    logger.info(f'数据库文件: {db_path}')
    logger.info(f'文件大小: {os.path.getsize(db_path):,} 字节')

    # 2. 至少一个数据源存在
    sources_found = 0
    if os.path.exists(skill_map_path):
        logger.info(f'skill_map.json: {skill_map_path}')
        sources_found += 1
    else:
        logger.warning(f'skill_map.json 不存在: {skill_map_path}')

    if os.path.exists(skill_conf_path):
        logger.info(f'SKILL_CONF.json: {skill_conf_path}')
        sources_found += 1
    else:
        logger.warning(f'SKILL_CONF.json 不存在: {skill_conf_path}')

    if os.path.exists(moves_json_path):
        logger.info(f'moves.json: {moves_json_path}')
        sources_found += 1
    else:
        logger.warning(f'moves.json 不存在: {moves_json_path}')

    if sources_found == 0:
        logger.error('所有数据源均不存在，至少需要一个')
        return False

    # 3. 检查 game_skill_id_maps 表是否存在
    try:
        conn = sqlite3.connect(db_path)
        cur = conn.cursor()
        tables = [row[0] for row in cur.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()]
        conn.close()

        if 'game_skill_id_maps' not in tables:
            logger.error(
                'game_skill_id_maps 表不存在！'
                '请先运行应用让数据库迁移到 schema v7+'
            )
            return False
        logger.info('game_skill_id_maps 表已存在 ✓')
    except Exception as e:
        logger.error(f'数据库检查失败: {e}')
        return False

    return True


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='回填 game_skill_id_maps 映射表（多数据源合并）',
    )
    parser.add_argument('--db', default=DEFAULT_DB,
                        help='数据库路径 (默认: 权威开发库 .dev_data/loy_showdown.sqlite)')
    parser.add_argument('--skill-map', default=DEFAULT_SKILL_MAP,
                        help='skill_map.json 路径（主源）')
    parser.add_argument('--skill-conf', default=DEFAULT_SKILL_CONF,
                        help='SKILL_CONF.json 路径（补全源）')
    parser.add_argument('--moves-json', default=DEFAULT_MOVES_JSON,
                        help='moves.json 路径（备用补全源，pak-public-kit）')
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式：不实际写入数据库')
    parser.add_argument('--force', action='store_true',
                        help='强制模式：清空映射表后重新导入')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='显示详细日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)
    logger.info('=' * 60)
    logger.info('开始回填 game_skill_id_maps 映射表')
    logger.info(f'时间: {datetime.now():%Y-%m-%d %H:%M:%S}')
    logger.info(f'DRY-RUN: {args.dry_run}')
    logger.info(f'FORCE: {args.force}')
    logger.info('=' * 60)

    # 前置检查
    if not pre_check(args.db, args.skill_map, args.skill_conf, args.moves_json, logger):
        logger.error('前置检查失败，终止执行')
        sys.exit(1)

    # 数据库备份（抓取失败时可用 restore_db.py 回滚）
    try:
        from backup_db import backup_db
        backup_db(args.db, logger)
    except Exception as e:
        logger.warning(f'数据库备份失败（不阻断抓取）: {e}')

    # 执行回填
    t0 = time.time()
    stats = run_backfill(
        args.db, args.skill_map, args.skill_conf, args.moves_json,
        logger, args.dry_run, args.force,
    )
    elapsed = time.time() - t0

    # 输出统计
    logger.info('-' * 60)
    logger.info('回填统计:')
    logger.info(f'  本地技能总数:       {stats["total_db_skills"]}')
    logger.info(f'  匹配成功的名称数:   {stats["matched_names"]}')
    logger.info(f'  本地缺失的名称数:   {stats["local_missing_names"]}')
    logger.info(f'  上游孤立的名称数:   {stats["source_no_match_names"]}')
    logger.info(f'  游戏技能 ID 总数:   {stats["total_game_ids_in_map"]}')
    logger.info(f'  新插入映射行数:     {stats["inserted_rows"]}')
    logger.info(f'  已存在跳过行数:     {stats["skipped_existing"]}')
    logger.info(f'  总耗时:             {elapsed:.2f}s')
    logger.info('=' * 60)

    if stats['local_missing_names'] > 0:
        logger.warning(
            f'有 {stats["local_missing_names"]} 个本地技能在所有数据源中找不到对应名称，'
            f'请用 -v 参数查看详细列表'
        )


if __name__ == '__main__':
    main()
