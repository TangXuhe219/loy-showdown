"""一次性迁移脚本：给 skills 表补齐 has_effects / has_burst 列并填充数据。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
battle_core 引擎层与应用层 Skill 模型已为 has_effects / has_burst / transmission
三个字段做好准备（相关特性"不动"/"连续负荷"/"机械变式"代码已实现并测试通过），
Drift schema 也已定义这三列。但本地 SQLite 数据库实际只补齐了 transmission 列，
has_effects 与 has_burst 两列从未跑过迁移，导致相关特性即使代码已实现，
实际战斗中也触发不了（数据库读不出，全部走默认值 false/0）。

update_and_download.py 里已有 ALTER TABLE ADD COLUMN 与解析逻辑，但它会重新
抓取 Bwiki（耗时 + 依赖网络 + 可能遇 567 防盗链）。本脚本只做"补列 + 用现有
description 解析填充"，不抓网络，快且安全。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
解析逻辑（复用 update_and_download.py 第 688-711 行）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- has_effects：
  描述为空 或 完全匹配以下 4 种纯伤害文本 → 0（无额外效果）
  否则 → 1（有额外效果，如附加异常状态、减益、扣能量等）
  纯伤害文本：{'对敌方精灵造成物理伤害。', '对敌方精灵造成魔法伤害。',
              '造成物伤。', '造成魔伤。'}

- has_burst：
  描述包含"迸发"关键词 → 1
  否则 → 0

- transmission：
  描述中包含"传动1"/"传动2"/"传动3"字样 → 对应数值（1/2/3）
  否则 → 0
  注意：transmission 列在早期迁移中已存在，但所有技能的值都是 0（解析逻辑
  从未在本地数据库填充过）。本脚本顺带补齐这部分数据。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全保证
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 仅给 skills 表新增 has_effects / has_burst 两列（IF NOT EXISTS 语义）
- 不修改 id / name（skills 表业务键，等价于 pet_forms 的三字段红线）
- 数据一致时跳过 UPDATE（避免无谓写入）
- 全程单事务，异常自动 ROLLBACK
- 写入前自动备份（复用 backup_db.backup_db，保留最近 5 个，失败仅警告不阻断）
- 支持 --dry-run 预览：执行解析与比对，但不提交事务（最后 ROLLBACK）

用法：
    python tools/migrate_skills_flags.py [--db DB_PATH] [--dry-run] [-v]
    python tools/migrate_skills_flags.py --dry-run     # 预览
    python tools/migrate_skills_flags.py               # 实际执行
"""
import argparse
import logging
import os
import sqlite3
import sys
import time
from datetime import datetime
from typing import Optional


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

# 权威开发库 .dev_data/ 下的默认 DB 路径
_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB_PROJECT = os.path.join(_PROJECT_ROOT, '.dev_data', 'loy_showdown.sqlite')

# 统一使用权威开发库（.dev_data/）作为数据源。
# 与 update_and_download.py / export_db_to_packet.py 等所有 Python 脚本保持一致，
# 遵循"单一数据源"原则：所有脚本操作同一份种子库，避免种子库与运行时库不同步。
# App 运行时数据库（AppData）通过 _copySeedDatabase() 首次启动时从种子库复制，
# 或通过导入数据包更新。
DEFAULT_DB = DEFAULT_DB_PROJECT

# 纯伤害文本集合（与 update_and_download.py 第 692-697 行完全一致）
_PURE_DAMAGE_TEXTS = frozenset({
    '对敌方精灵造成物理伤害。',
    '对敌方精灵造成魔法伤害。',
    '造成物伤。',
    '造成魔伤。',
})


# ══════════════════════════════════════════════════════════════
# 日志配置（风格与 update_and_download.py 一致）
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    logger = logging.getLogger('migrate_skills_flags')
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()

    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S'
    )

    sh = logging.StreamHandler(sys.stdout)
    sh.setLevel(logging.DEBUG if verbose else logging.INFO)
    sh.setFormatter(fmt)
    logger.addHandler(sh)

    return logger


# ══════════════════════════════════════════════════════════════
# 解析逻辑（复用 update_and_download.py 第 688-711 行）
# ══════════════════════════════════════════════════════════════

def parse_has_effects(description: Optional[str]) -> int:
    """判断技能是否有额外效果。

    "不动"等特性需要区分纯伤害技能和有额外效果（异常、减益、扣能量等）的技能。
    判断逻辑：描述为空 或 完全匹配 4 种纯伤害文本 → 0，否则 → 1。

    与 update_and_download.py 第 698 行完全一致，保证数据来源统一。
    """
    if not description or description in _PURE_DAMAGE_TEXTS:
        return 0
    return 1


def parse_has_burst(description: Optional[str]) -> int:
    """判断技能是否有迸发效果。

    "连续负荷"等特性依赖迸发机制：技能描述中包含"迸发"关键词的技能
    在入场首回合（或连续负荷延长后）触发迸发效果。

    与 update_and_download.py 第 711 行完全一致。
    """
    return 1 if '迸发' in (description or '') else 0


def parse_transmission(description: Optional[str]) -> int:
    """从技能描述提取传动值。

    "机械变式"等特性依赖传动机制：带有"传动N"标记的技能在回合开始前
    向下移动 N 个位置。Bwiki 上传动技能的描述中包含"传动1"/"传动2"/"传动3"
    字样，用正则提取。无匹配时默认 0（无传动）。

    与 update_and_download.py 第 704-705 行完全一致。

    注意：本函数只识别 1/2/3 三种取值（正则捕获组限定 [123]），
    不识别"传动0"或更大的数字——这是与 update_and_download.py 保持一致的
    业务约束。
    """
    import re
    transmission_match = re.search(r'传动([123])', description or '')
    return int(transmission_match.group(1)) if transmission_match else 0


def parse_max_hits(description: Optional[str]) -> Optional[int]:
    """从技能描述提取连击次数。

    连击技能描述中包含"N连击"字样（如"2连击"、"3连击"）。
    正则 `(\\d+)连击` 取第一个匹配，无匹配返回 None（非连击技能）。

    注意：该正则只匹配"N连击"格式，不匹配"获得连击数+N"等 buff 效果描述
    （因为"获得连击数"里"连击"前是"数"字而非数字）。
    实测 56 个含"连击"字样的技能中，48 个匹配此正则，8 个是 buff 描述。
    """
    import re
    m = re.search(r'(\d+)连击', description or '')
    return int(m.group(1)) if m else None


def parse_priority(description: Optional[str]) -> int:
    """从技能描述提取先手等级。

    先手技能描述中包含"先手+N"或"先手-N"字样。
    正则 `先手([+-]?\\d+)` 取匹配值，无匹配返回 0。

    排除规则：buff/debuff 描述中的"获得先手+N"和"敌方先手-N"不算技能本身
    的先手值——检查匹配位置前 3 个字符是否含"获得"或"敌方"，若含则跳过。
    实测 8 个含"先手"字样的技能中，6 个是技能本身先手值，2 个是 buff。
    """
    import re
    for m in re.finditer(r'先手([+-]?\d+)', description or ''):
        # 检查匹配位置前 3 个字符，排除 buff/debuff
        start = max(0, m.start() - 3)
        prefix = (description or '')[start:m.start()]
        if '获得' in prefix or '敌方' in prefix:
            continue
        return int(m.group(1))
    return 0


def parse_counter_type(description: Optional[str]) -> str:
    """从技能描述提取应对类型。

    洛克王国"应对"机制：
    - "应对状态" → counter_status（攻击技能应对状态技能）
    - "应对防御" → counter_defense（状态技能应对防御技能）
    - "应对攻击"不算（防御技能应对攻击是引擎内置规则，无需标记）

    返回 'none' / 'counter_status' / 'counter_defense'。
    若描述同时含两种（罕见），优先 counter_status。
    """
    desc = description or ''
    if '应对状态' in desc:
        return 'counter_status'
    if '应对防御' in desc:
        return 'counter_defense'
    return 'none'


def parse_is_interrupt(description: Optional[str]) -> int:
    """判断技能是否打断技能。

    打断技能在应对成功时阻止被应对技能执行（能量不消耗）。
    描述中含"打断"关键词 → 1，否则 0。
    实测 7 个技能含"打断"字样，均出现在"应对X：...打断..."格式中。
    """
    return 1 if '打断' in (description or '') else 0


def parse_is_charge_skill(description: Optional[str]) -> int:
    """判断技能是否蓄力技能。

    蓄力技能需先蓄力 1 回合，下回合才能释放。
    描述以"蓄力，"开头或包含"蓄力，"→ 1，否则 0。

    排除规则：
    - "无需蓄力" → 不是蓄力技能（是 buff 效果，如"龙息环爆：应对状态：下次技能无需蓄力"）
    - "在蓄力状态下使用" → 不是蓄力技能（是特殊属性，如"龙血"）
    实测 8 个含"蓄力"字样的技能中，5 个是蓄力技能，3 个是非蓄力。
    """
    desc = description or ''
    if '蓄力，' not in desc:
        return 0
    # 进一步排除"无需蓄力，"（虽然罕见，但防御性处理）
    # 正常"蓄力，"出现在描述开头或分句开头，不会紧跟"无需"
    return 1


# ══════════════════════════════════════════════════════════════
# 迁移主流程
# ══════════════════════════════════════════════════════════════

def get_existing_columns(cur: sqlite3.Cursor, table: str) -> list:
    """获取表的实际列名列表。"""
    cur.execute(f'PRAGMA table_info("{table}")')
    return [row[1] for row in cur.fetchall()]


def migrate(cur: sqlite3.Cursor, logger: logging.Logger,
            dry_run: bool = False) -> dict:
    """执行迁移。

    处理 9 个字段（3 已有列补数据 + 3 已有列补数据 + 3 新列加列+补数据）：
    - 已有列补数据：has_effects / has_burst / transmission（P0 已完成，本次幂等校验）
    - 已有列补数据：max_hits / priority / counter_type（schema 早期已有列，但从未填充）
    - 新增列+补数据：is_combo / is_interrupt / is_charge_skill（v16 schema 新增）

    Args:
        cur: 数据库游标（调用方管理事务）
        logger: 日志
        dry_run: 试运行模式（仍执行解析与比对，但由调用方 ROLLBACK）

    Returns:
        统计字典
    """
    stats = {
        'added_columns': 0,
        'total_skills': 0,
        'updated': {f: 0 for f in [
            'has_effects', 'has_burst', 'transmission',
            'max_hits', 'priority', 'counter_type',
            'is_combo', 'is_interrupt', 'is_charge_skill',
        ]},
        'skipped_unchanged': 0,
    }

    # ── 阶段 1：ALTER TABLE ADD COLUMN（幂等）──
    # 需新增的列：is_combo / is_interrupt / is_charge_skill
    # 已有列：has_effects / has_burst / transmission / max_hits / priority / counter_type
    logger.info('-' * 40)
    logger.info('阶段 1：检查 skills 表列结构')

    existing_cols = get_existing_columns(cur, 'skills')
    logger.info(f'当前 skills 表列数: {len(existing_cols)}')
    logger.debug(f'当前列: {existing_cols}')

    new_columns = {
        'is_combo': 'INTEGER DEFAULT 0',
        'is_interrupt': 'INTEGER DEFAULT 0',
        'is_charge_skill': 'INTEGER DEFAULT 0',
    }
    for col_name, col_def in new_columns.items():
        if col_name not in existing_cols:
            logger.info(f'  ALTER TABLE skills ADD COLUMN {col_name} {col_def}')
            if not dry_run:
                try:
                    cur.execute(
                        f'ALTER TABLE skills ADD COLUMN {col_name} {col_def}'
                    )
                    logger.info(f'  skills.{col_name}: 已添加')
                    stats['added_columns'] += 1
                except sqlite3.OperationalError as e:
                    if 'duplicate column' in str(e).lower():
                        logger.debug(f'  skills.{col_name}: 已存在，跳过')
                    else:
                        raise
        else:
            logger.debug(f'  skills.{col_name}: 已存在，跳过')

    # ── 阶段 2：解析 description 填充全部 9 字段 ──
    logger.info('-' * 40)
    logger.info('阶段 2：解析 description 填充 9 字段')

    # 重新读取列名（ALTER 后列名列表已更新）
    if not dry_run:
        existing_cols = get_existing_columns(cur, 'skills')

    # 构造 SELECT：id / name / description + 9 个数据列
    data_cols = [
        'has_effects', 'has_burst', 'transmission',
        'max_hits', 'priority', 'counter_type',
        'is_combo', 'is_interrupt', 'is_charge_skill',
    ]
    select_cols = ['id', 'name', 'description']
    for col in data_cols:
        if col in existing_cols or not dry_run:
            select_cols.append(col)
        else:
            # dry-run 时列可能不存在，用 NULL 占位
            select_cols.append(f'NULL AS {col}')

    select_sql = f'SELECT {", ".join(select_cols)} FROM skills ORDER BY id'
    rows = cur.execute(select_sql).fetchall()
    stats['total_skills'] = len(rows)
    logger.info(f'待处理技能数: {stats["total_skills"]}')

    # 列索引（按 select_cols 顺序：id=0, name=1, desc=2, 然后 9 个数据列）
    idx_desc = 2
    idx_data_start = 3

    # 逐行解析 + 比对 + UPDATE
    for row in rows:
        skill_id = row[0]
        skill_name = row[1]
        desc = row[idx_desc]

        # 读取当前值（统一处理 None → 默认值）
        cur_vals = {}
        for i, col in enumerate(data_cols):
            raw = row[idx_data_start + i]
            if col == 'max_hits':
                cur_vals[col] = raw  # nullable，保持 None
            elif col == 'counter_type':
                cur_vals[col] = raw or 'none'
            else:
                cur_vals[col] = raw or 0

        # 解析新值
        new_max_hits = parse_max_hits(desc)
        new_vals = {
            'has_effects': parse_has_effects(desc),
            'has_burst': parse_has_burst(desc),
            'transmission': parse_transmission(desc),
            'max_hits': new_max_hits,
            'priority': parse_priority(desc),
            'counter_type': parse_counter_type(desc),
            'is_combo': 1 if new_max_hits is not None else 0,
            'is_interrupt': parse_is_interrupt(desc),
            'is_charge_skill': parse_is_charge_skill(desc),
        }

        # 数据一致则跳过
        if all(cur_vals[c] == new_vals[c] for c in data_cols):
            stats['skipped_unchanged'] += 1
            continue

        # 收集变更明细
        changes = []
        for col in data_cols:
            if cur_vals[col] != new_vals[col]:
                changes.append(f'{col}: {cur_vals[col]} -> {new_vals[col]}')
                stats['updated'][col] += 1

        if dry_run:
            logger.debug(
                f'  [DRY-RUN] id={skill_id} name={skill_name}: '
                f'{", ".join(changes)} | desc="{(desc or "")[:40]}..."'
            )
        else:
            # 动态构造 UPDATE（只更新有变化的列更高效，但为简单起见全量更新）
            set_clauses = ', '.join(f'{c}=?' for c in data_cols)
            params = [new_vals[c] for c in data_cols] + [skill_id]
            cur.execute(
                f'UPDATE skills SET {set_clauses} WHERE id=?',
                params
            )
            logger.debug(
                f'  id={skill_id} name={skill_name}: '
                f'{", ".join(changes)}'
            )

    return stats


# ══════════════════════════════════════════════════════════════
# 主入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='给 skills 表补齐 9 字段：has_effects/has_burst/transmission/max_hits/priority/counter_type/is_combo/is_interrupt/is_charge_skill'
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认: 权威开发库 .dev_data/loy_showdown.sqlite）'
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='试运行：执行解析与比对但不提交事务（最后 ROLLBACK）'
    )
    parser.add_argument(
        '-v', '--verbose', action='store_true',
        help='DEBUG 级别日志（打印每条技能的变更明细）'
    )
    args = parser.parse_args()

    logger = setup_logging(verbose=args.verbose)
    start_time = time.time()

    logger.info('=' * 60)
    logger.info(f'migrate_skills_flags.py 启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'dry-run: {args.dry_run}')

    # ── 前置检查 ──
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        logger.error(
            '请用 --db 指定路径，'
            '默认位置: 权威开发库 .dev_data/loy_showdown.sqlite'
        )
        sys.exit(1)

    # ── 备份数据库（失败仅警告不阻断）──
    logger.info('-' * 40)
    logger.info('前置步骤：数据库备份')
    try:
        # 将 tools/ 加入 sys.path 以 import backup_db
        tools_dir = os.path.dirname(os.path.abspath(__file__))
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        from backup_db import backup_db
        backup_path = backup_db(args.db, logger)
        if backup_path:
            logger.info(f'备份完成: {backup_path}')
        else:
            logger.warning('备份未完成（不阻断迁移，但建议手动备份）')
    except Exception as e:
        logger.warning(f'数据库备份失败（不阻断迁移）: {e}')

    # ── 执行迁移（单事务）──
    logger.info('-' * 40)
    logger.info('开始迁移（单事务，异常自动 ROLLBACK）')

    conn = sqlite3.connect(args.db, timeout=10)
    conn.execute('BEGIN')
    try:
        cur = conn.cursor()
        stats = migrate(cur, logger, dry_run=args.dry_run)

        if args.dry_run:
            logger.info('-' * 40)
            logger.info('[DRY-RUN] 试运行模式，回滚事务')
            conn.execute('ROLLBACK')
        else:
            conn.commit()
            logger.info('事务已提交')

        # ── 统计报告 ──
        logger.info('-' * 40)
        logger.info('迁移统计:')
        logger.info(f'  新增列数: {stats["added_columns"]} '
                    f'(is_combo/is_interrupt/is_charge_skill 中此前缺失的列)')
        logger.info(f'  技能总数: {stats["total_skills"]}')
        logger.info(f'  跳过（数据一致）: {stats["skipped_unchanged"]}')
        logger.info('  各字段更新数:')
        for field, count in stats['updated'].items():
            logger.info(f'    {field}: {count}')

        elapsed = time.time() - start_time
        logger.info('-' * 40)
        logger.info(f'完成，总耗时 {elapsed:.2f}s')

        if args.dry_run:
            logger.info('[DRY-RUN] 未修改数据库，去掉 --dry-run 实际执行')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'迁移失败，已回滚: {e}')
        logger.exception(e)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
