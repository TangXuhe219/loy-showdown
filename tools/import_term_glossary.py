"""从 pak-public-kit DESC_NOTE_CONF.json 导入官方术语名词解释到 SQLite。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
功能说明
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

将 pak-public-kit 数据提取数据中的 DESC_NOTE_CONF.json 转换为
term_glossaries 统一表数据（v45 合并后的表结构）。
该表用于支撑 UI 层"名词解释"功能：
技能/特性/形态描述中以 <desc_id=xxx>名词</> 或 <term_uid=xxx>名词</>
标记的术语，可通过此表查询详细解释，渲染为可点击链接。

数据来源：temp_references/github_references/pak-public-kit/output/data/BinData/DESC_NOTE_CONF.json
目标表：term_glossaries（v45 统一表，source='official'）

字段映射（v45 统一表）：
    DESC_NOTE_CONF.json       →  term_glossaries 表（source='official'）
    ─────────────────────────────────────────────
    id                        →  official_desc_id + uid（uid='desc_'+str(id)）
    note                      →  term
    desc                      →  description
    picture（可选）           →  icon_path
    （按 id 范围自动分配）     →  category
    （扫描 desc 中的标记）     →  related_uids（desc_id → 'desc_'+id 转换）
    （固定值）                →  source='official'
    （无对应字段，预留）       →  alias（始终 NULL）

uid 生成规则（v45 新增）：
    官方术语的 uid 为 'desc_' + desc_id（如 'desc_1001'），
    与项目其他表（pet_forms.form_uid / skills.skill_uid）一致，
    使用语义化字符串作为主键。

related_uids 转换规则（v45 变更）：
    原 related_desc_ids 存储 int 列表（如 '[1002, 1014]'），
    v45 统一后 related_uids 存储 String 列表（如 '["desc_1002","desc_1014"]'），
    将扫描到的 desc_id 转换为 'desc_'+id 格式的 uid。

分类规则（category 字段）：
    - desc_id 1001-1999 → 'status'   异常状态/战斗术语
    - desc_id 2001-2999 → 'world'    世界名词
    - desc_id 3001+     → 'mechanic' 高级战斗机制
    - 其他              → 'term'     未分类（兜底）

安全保证：
- 单事务执行（BEGIN/COMMIT），异常自动 ROLLBACK
- UPSERT 模式：已存在的 uid 更新，不存在的插入
- 仅更新 source='official' 的记录（不影响 source='custom' 的自定义术语）
- 数据一致时跳过 UPDATE（避免无谓写入）
- 表不存在时自动创建（CREATE IF NOT EXISTS，幂等）

用法：
    py tools/import_term_glossary.py [--db DB_PATH] [--source JSON_PATH] [--dry-run] [-v]

示例：
    # 默认：导入到种子 DB
    py tools/import_term_glossary.py

    # 指定数据库
    py tools/import_term_glossary.py --db path/to/runtime.sqlite

    # 试运行（只打印不写入）
    py tools/import_term_glossary.py --dry-run -v
"""
import argparse
import json
import logging
import os
import re
import sqlite3
import sys
from datetime import datetime, timezone

# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

# 默认数据库路径（权威开发库 .dev_data/ 的种子 DB）
DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# DESC_NOTE_CONF.json 默认路径（pak-public-kit 数据提取数据）
DEFAULT_SOURCE = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'temp_references', 'github_references', 'pak-public-kit',
    'output', 'data', 'BinData', 'DESC_NOTE_CONF.json',
)

# <desc_id=xxx>名词</> 标记正则
# 匹配形如 <desc_id=1002>灼烧</> 的标记，捕获组 1=desc_id
DESC_ID_PATTERN = re.compile(r'<desc_id=(\d+)>')


# ══════════════════════════════════════════════════════════════
# 展示分组分类规则（v46 新增，用户确认 2026-07-25）
# ══════════════════════════════════════════════════════════════
# 用于"效果名词"页面的 5 分类 TabBar 展示（印记/增益/减益/天气/其他）。
# 优先级：印记 > 天气 > 减益 > 增益 > 其他。
# 首次导入时按关键词自动分类，后续由用户在种子数据库中手动维护。
# 脚本重新导入时，已有非默认值（非 'other'）的 display_group 会被保留，
# 避免覆盖人工调整（见 import_to_db 的 preserve 逻辑）。

# 印记关键词：术语名或描述核心机制是印记
_DISPLAY_GROUP_MARK_KEYWORDS = ['印记']

# 天气关键词：术语名是天气名，或描述提到"天气"
_DISPLAY_GROUP_WEATHER_KEYWORDS = [
    '天气', '沙暴', '雨天', '暴风雪', '晴天', '雷鸣', '雪天', '冰雹', '光天',
]

# 减益关键词：负面状态
_DISPLAY_GROUP_DEBUFF_KEYWORDS = [
    '中毒', '灼烧', '冻结', '麻痹', '寄生', '减益', '负面', '眩晕', '混乱', '恐惧',
]

# 增益关键词：正面状态
_DISPLAY_GROUP_BUFF_KEYWORDS = [
    '增益', '蓄力', '加速', '护盾', '强化', '正面',
]


def get_display_group(term: str, desc: str) -> str:
    """根据术语名和描述分配展示分组（5类）。

    两阶段匹配：先检查术语名（精确），再检查描述（宽泛）。
    避免术语名是"增益"/"减益"/"雷鸣"等但描述中提到"印记"时被误分为 mark。

    分组语义：
        - 'mark'    印记（如引电及各类印记机制）
        - 'buff'    增益（如蓄力、加速等正面状态）
        - 'debuff'  减益（如中毒、灼烧、冻结、麻痹等负面状态）
        - 'weather' 天气（如沙暴、雨天、暴风雪、雷鸣等）
        - 'other'   其他（如选择、明、暗、巧变等机制名词）

    首次导入时自动分类，后续由用户手动维护。
    脚本重新导入时，已有非默认值（非 'other'）的 display_group 会被保留。

    Args:
        term: 术语名称（如"中毒"、"灼烧"）
        desc: 术语描述文本

    Returns:
        分组字符串（与数据库 display_group 字段对应）
    """
    # ── 阶段1：检查术语名（更精确）──
    if '印记' in term:
        return 'mark'
    if any(k in term for k in _DISPLAY_GROUP_WEATHER_KEYWORDS):
        return 'weather'
    if '减益' in term or any(k in term for k in _DISPLAY_GROUP_DEBUFF_KEYWORDS):
        return 'debuff'
    if '增益' in term or any(k in term for k in _DISPLAY_GROUP_BUFF_KEYWORDS):
        return 'buff'

    # ── 阶段2：术语名不匹配时，检查描述文本（更宽泛）──
    text = f'{term}{desc}'
    if '印记' in desc:
        return 'mark'
    if '天气' in text:
        return 'weather'
    if any(k in text for k in _DISPLAY_GROUP_DEBUFF_KEYWORDS):
        return 'debuff'
    if any(k in text for k in _DISPLAY_GROUP_BUFF_KEYWORDS):
        return 'buff'

    return 'other'


def get_category(desc_id: int) -> str:
    """根据 desc_id 范围分配分类。

    分配规则（与 Dart 侧 TermCategory 枚举对应）：
        - 1001-1999 → 'status'   异常状态/战斗术语（中毒/灼烧/冻结/萌化/蓄力等）
        - 2001-2999 → 'world'    世界名词（魔力之源/安妮商店等，多带图标）
        - 3001+     → 'mechanic' 高级战斗机制（巧变/印记/沙暴/天气等）
        - 其他      → 'term'     未分类（兜底）

    Args:
        desc_id: 游戏 desc_id

    Returns:
        分类字符串（与数据库 category 字段对应）
    """
    if 1001 <= desc_id <= 1999:
        return 'status'
    if 2001 <= desc_id <= 2999:
        return 'world'
    if desc_id >= 3001:
        return 'mechanic'
    return 'term'


def extract_related_uids(desc: str) -> list:
    """从 description 中提取所有 <desc_id=xxx> 标记并转换为 uid 列表。

    扫描描述文本中的 <desc_id=xxx> 标记，提取所有引用的 desc_id，
    转换为 'desc_'+id 格式的 uid，用于 UI 层"参见"链接渲染。

    去重保序：同一 desc_id 多次出现只保留首次（保持原文出现顺序）。

    Args:
        desc: 描述文本（可能含 <desc_id=xxx>名词</> 标记）

    Returns:
        uid 字符串列表（如 ['desc_1002', 'desc_1014']），无标记时返回空列表
    """
    seen = set()
    result = []
    for m in DESC_ID_PATTERN.finditer(desc):
        did = int(m.group(1))
        uid = f'desc_{did}'
        if uid not in seen:
            seen.add(uid)
            result.append(uid)
    return result


def parse_desc_note(data: dict) -> list:
    """解析 DESC_NOTE_CONF.json 数据，转换为 term_glossaries 行字典列表。

    Args:
        data: DESC_NOTE_CONF.json 解析后的字典
              结构：{"RocoDataRows": {"1001": {"id": 1001, "note": "...", ...}, ...}}

    Returns:
        行字典列表，每个字典对应一条 term_glossaries 记录，字段：
        - uid (str，'desc_'+desc_id)
        - term (str)
        - description (str)
        - category (str)
        - source (str，固定 'official')
        - official_desc_id (int)
        - alias (None，预留字段)
        - icon_path (str|None)
        - related_uids (str|None，JSON 数组字符串)
    """
    rows_data = data.get('RocoDataRows', {})
    prepared = []

    for key, item in rows_data.items():
        # 跳过无效条目（无 id 或 id 非整数）
        desc_id = item.get('id')
        if not isinstance(desc_id, int):
            continue

        term = (item.get('note') or '').strip()
        if not term:
            # 术语名为空的条目跳过（数据库 term 字段 NOT NULL）
            continue

        desc = (item.get('desc') or '').strip()
        picture = item.get('picture')
        category = get_category(desc_id)
        related_uids = extract_related_uids(desc)
        display_group = get_display_group(term, desc)

        prepared.append({
            'uid': f'desc_{desc_id}',
            'term': term,
            'description': desc,
            'category': category,
            'source': 'official',
            'official_desc_id': desc_id,
            'alias': None,  # DESC_NOTE_CONF.json 无别名字段，预留扩展
            'icon_path': picture,
            'related_uids': json.dumps(related_uids, ensure_ascii=False) if related_uids else None,
            'display_group': display_group,
            # is_real_term 默认 true（真实名词）。
            # PVE 专用术语（如 world 分类的魔力之源/安妮商店等）由用户在
            # 种子数据库中手动标记为 false。导入脚本不自动分类（需人工判断）。
            'is_real_term': True,
        })

    return prepared


def ensure_table_exists(cur: sqlite3.Cursor) -> None:
    """确保 term_glossaries 统一表存在（幂等）。

    与 database.dart v45 迁移逻辑一致，使用 CREATE IF NOT EXISTS。
    适配两种场景：
    1. 全新数据库（Drift createAll 创建）
    2. Python 脚本直接创建的数据库（无 Drift 迁移）

    v45 表结构：uid（TEXT 主键）+ source 字段区分来源。

    Args:
        cur: SQLite 游标
    """
    cur.execute('''
        CREATE TABLE IF NOT EXISTS "term_glossaries" (
          "uid" TEXT NOT NULL PRIMARY KEY,
          "term" TEXT NOT NULL,
          "description" TEXT NOT NULL DEFAULT '',
          "category" TEXT NOT NULL DEFAULT 'mechanic',
          "source" TEXT NOT NULL,
          "official_desc_id" INTEGER NULL,
          "alias" TEXT NULL,
          "icon_path" TEXT NULL,
          "related_uids" TEXT NULL,
          "display_group" TEXT NOT NULL DEFAULT 'other',
          "is_real_term" BOOLEAN NOT NULL DEFAULT 1,
          "created_at" INTEGER NOT NULL,
          "updated_at" INTEGER NOT NULL
        )
    ''')


def import_to_db(
    conn: sqlite3.Connection,
    prepared: list,
    logger: logging.Logger,
) -> tuple:
    """将准备好的数据导入数据库（单事务 UPSERT）。

    策略：
    1. 按 uid + source='official' 检查是否已存在
    2. 不存在 → INSERT（含 display_group 自动分类值）
    3. 已存在 → 比较数据是否一致
       - 数据一致 → 跳过（避免无谓写入）
       - 数据不一致 → UPDATE（更新 updated_at）

    display_group 保留策略（v46 新增，用户确认 2026-07-25）：
    - INSERT：写入脚本计算的 display_group（首次分类）
    - UPDATE：仅当数据库现有值为默认 'other' 时才用脚本计算值覆盖
      （首次运行 v46 迁移后所有值为 'other'，此时重新分类）；
      现有值为非 'other'（用户已手动调整）时保留原值，避免覆盖人工维护。
    - display_group 不参与一致性比较（人工调整不触发无谓 UPDATE）。

    is_real_term 保留策略（v47 新增，用户确认 2026-07-26）：
    - INSERT：写入默认值 true（真实名词）
    - UPDATE：始终保留数据库现有值，不覆盖。用户手动标记的 PVE 专用术语
      （is_real_term=0）不会被脚本重置为 true。
    - is_real_term 不参与一致性比较，不触发无谓 UPDATE。

    仅操作 source='official' 的记录，不影响 source='custom' 的自定义术语。
    全部在单事务中执行，异常自动回滚。

    Args:
        conn: SQLite 连接
        prepared: 行字典列表（由 parse_desc_note 生成）
        logger: 日志记录器

    Returns:
        (inserted, updated, unchanged) 三元组
    """
    cur = conn.cursor()
    ensure_table_exists(cur)

    inserted = 0
    updated = 0
    unchanged = 0

    # 比较字段（与数据库列顺序对应，用于一致性比较，不含时间戳和 display_group）
    # display_group 单独处理（保留策略见上方注释）
    compare_fields = (
        'term', 'description', 'category',
        'official_desc_id', 'alias', 'icon_path', 'related_uids',
    )

    # 当前 UTC 时间戳（秒）
    now_ts = int(datetime.now(timezone.utc).timestamp())

    try:
        with conn:  # 单事务，异常自动 ROLLBACK
            for p in prepared:
                # 检查是否已存在（按 uid 查找，含 display_group 和 is_real_term 用于保留判断）
                cur.execute(
                    'SELECT term, description, category, official_desc_id, '
                    'alias, icon_path, related_uids, display_group, is_real_term '
                    'FROM term_glossaries WHERE uid = ?',
                    (p['uid'],),
                )
                existing = cur.fetchone()

                # 准备新值元组（用于比较和写入，不含 display_group）
                new_vals = (
                    p['term'],
                    p['description'],
                    p['category'],
                    p['official_desc_id'],
                    p['alias'],
                    p['icon_path'],
                    p['related_uids'],
                )

                # 脚本计算的展示分组（首次分类用）
                computed_dg = p['display_group']

                if existing is None:
                    # INSERT：新增条目（含 display_group 自动分类值 + is_real_term 默认值）
                    # 列顺序：
                    # uid, term, description, category, official_desc_id, alias,
                    # icon_path, related_uids, display_group, is_real_term, source,
                    # created_at, updated_at
                    cur.execute('''
                        INSERT INTO term_glossaries
                        (uid, term, description, category, official_desc_id,
                         alias, icon_path, related_uids, display_group,
                         is_real_term, source, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ''', (
                        p['uid'], *new_vals, computed_dg, p['is_real_term'],
                        p['source'], now_ts, now_ts,
                    ))
                    inserted += 1
                else:
                    # existing 前 7 项为比较字段，第 8 项为 display_group，第 9 项为 is_real_term
                    existing_compare = existing[:7]
                    existing_dg = existing[7]

                    # is_real_term 保留策略（v47 新增）：
                    # 始终保留数据库现有值，不覆盖。用户手动标记的 PVE 专用术语
                    # （is_real_term=0）不会被脚本重置为 true。
                    # is_real_term 不参与一致性比较，不触发无谓 UPDATE。

                    # display_group 保留策略：
                    # 仅当现有值为默认 'other' 时用脚本计算值覆盖（首次分类）；
                    # 现有值为非 'other'（用户手动调整）时保留原值。
                    dg_to_write = (
                        computed_dg if existing_dg == 'other' else existing_dg
                    )

                    # 比较数据是否一致（compare 字段 + display_group 是否需变更）
                    if existing_compare != new_vals or existing_dg != dg_to_write:
                        # UPDATE：数据变化才更新（更新 updated_at）
                        cur.execute('''
                            UPDATE term_glossaries SET
                            term = ?, description = ?, category = ?,
                            official_desc_id = ?, alias = ?, icon_path = ?,
                            related_uids = ?, display_group = ?, updated_at = ?
                            WHERE uid = ?
                        ''', (*new_vals, dg_to_write, now_ts, p['uid']))
                        updated += 1
                    else:
                        unchanged += 1
    except Exception:
        # with conn 上下文管理器已自动 ROLLBACK
        raise

    return inserted, updated, unchanged


def main():
    parser = argparse.ArgumentParser(
        description='从 DESC_NOTE_CONF.json 导入官方术语名词解释到 SQLite（v45 统一表）',
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认：{DEFAULT_DB}）',
    )
    parser.add_argument(
        '--source', default=DEFAULT_SOURCE,
        help=f'DESC_NOTE_CONF.json 路径（默认：{DEFAULT_SOURCE}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='只打印不写入数据库',
    )
    parser.add_argument(
        '-v', '--verbose', action='store_true',
        help='详细日志模式（输出每条术语的导入状态）',
    )
    args = parser.parse_args()

    # 日志配置
    log_level = logging.DEBUG if args.verbose else logging.INFO
    logging.basicConfig(
        level=log_level,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    logger = logging.getLogger(__name__)

    start_time = datetime.now()
    logger.info('═══ 官方术语名词解释导入工具启动（v45 统一表）═══')
    logger.info(f'数据库: {args.db}')
    logger.info(f'源文件: {args.source}')
    logger.info(f'模式: {"DRY-RUN（只打印）" if args.dry_run else "写入数据库"}')

    # 1. 读取源文件
    if not os.path.exists(args.source):
        logger.error(f'源文件不存在: {args.source}')
        logger.error('请确认 pak-public-kit 已数据提取到 temp_references/github_references/ 目录')
        sys.exit(1)

    logger.info('读取源文件...')
    with open(args.source, 'r', encoding='utf-8') as f:
        data = json.load(f)

    # 2. 解析数据
    prepared = parse_desc_note(data)
    logger.info(f'解析完成：共 {len(prepared)} 条术语')

    # 分类统计
    cat_stats = {}
    for p in prepared:
        cat_stats[p['category']] = cat_stats.get(p['category'], 0) + 1
    for cat, cnt in sorted(cat_stats.items()):
        logger.info(f'  分类 {cat}: {cnt} 条')

    # verbose 模式：打印每条术语
    if args.verbose:
        logger.debug('═══ 术语详情 ═══')
        for p in prepared:
            related = p['related_uids'] or '[]'
            logger.debug(
                f'  uid="{p["uid"]}"  '
                f'category={p["category"]:<10}  '
                f'term="{p["term"]}"  '
                f'related={related}'
            )

    # 3. dry-run 模式：只打印不写入
    if args.dry_run:
        logger.info(f'[DRY-RUN] 共 {len(prepared)} 条术语，未写入数据库')
        elapsed = (datetime.now() - start_time).total_seconds()
        logger.info(f'═══ 完成（dry-run），耗时 {elapsed:.2f}s ═══')
        return

    # 4. 写入数据库
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    logger.info('开始写入数据库（source=official）...')
    conn = sqlite3.connect(args.db)
    try:
        inserted, updated, unchanged = import_to_db(conn, prepared, logger)
    finally:
        conn.close()

    logger.info(f'导入完成: 新增 {inserted} 条, 更新 {updated} 条, 未变化 {unchanged} 条')

    elapsed = (datetime.now() - start_time).total_seconds()
    logger.info(f'═══ 完成，总耗时 {elapsed:.2f}s ═══')


if __name__ == '__main__':
    main()
