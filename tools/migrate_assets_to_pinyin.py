"""
资源文件命名迁移脚本 — 将 assets/sprites/pets/ 下的中文命名统一为拼音格式

命名规则：
  旧命名（中文）：{精灵名}.png / {精灵名}({形态名}).png / {精灵名}(异色).png
  新命名（拼音）：JL_{精灵拼音}.png / JL_{精灵拼音}_{形态拼音}.png / JL_{精灵拼音}_yise.png

  示例：
    迪莫.png                      → JL_dimo.png
    鸭吉吉(蓬松的样子).png         → JL_yajiji_pengsongdeyangzi.png
    恶魔叮(异色).png              → JL_emoding_yise.png
    刺盔虫(本来的样子)(异色).png   → JL_cikuichong_benlaideyangzi_yise.png

同时更新数据库 sprite_local_path / shiny_sprite_local_path 字段，
并扫描 assets/icons/skills/ 确认已为拼音命名（JN_*.png），发现中文名文件也做迁移。

数据来源策略：
  以数据库 pet_forms 表为唯一真实来源（规则 16：规范定义优先）。
  通过 sprite_local_path / shiny_sprite_local_path 字段反查文件名 → (pet_name, form_name) 映射，
  避免直接解析文件名时因形态后缀缺失导致的误判。
  对不在 DB 中的文件，回退到文件名解析（regex 提取 pet_name / form_name / is_shiny）。

事务保护：
  所有 DB 更新在单事务中执行（BEGIN / COMMIT），异常时 ROLLBACK。
  文件重命名在事务提交前执行，确保 DB 与文件系统一致性。

依赖：
    pip install pypinyin

用法：
    python tools/migrate_assets_to_pinyin.py [--db PATH] [--dry-run] [--only sprites|skills]

    --db PATH      数据库路径（默认 .dev_data/loy_showdown.sqlite）
    --dry-run      预览模式：只显示将要重命名的文件，不实际执行
    --only TYPE    只迁移指定类型：sprites（精灵立绘）或 skills（技能图标）
"""
import argparse
import logging
import os
import re
import sqlite3
import sys
import time
from datetime import datetime

# 添加 tools 目录到 path，确保 import bwiki_common 成功
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bwiki_common import (
    setup_logging, normalize_pinyin,
    DEFAULT_DB, PROJECT_ROOT, ASSETS_DIR,
    SPRITES_DIR, ICONS_SKILL_DIR,
)

# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'migrate_assets_to_pinyin.log'
)

# 文件名前缀（与 update_bwiki_assets.py 的命名规则一致）
PREFIX_SPRITE = 'JL_'
PREFIX_SKILL = 'JN_'
SHINY_SUFFIX = '_yise'

# 异色标记（中文）
SHINY_MARKER = '异色'

# 支持的图片扩展名
IMAGE_EXTS = ('.png', '.webp')


# ══════════════════════════════════════════════════════════════
# 文件名解析
# ══════════════════════════════════════════════════════════════

def parse_chinese_filename(filename: str):
    """解析中文文件名，提取精灵名、形态名、是否异色。

    支持的命名模式（与 collect_all_assets.py 的 _build_sprite_filename 一致）：
      {精灵名}.png                       → ('精灵名', None, False)
      {精灵名}({形态名}).png              → ('精灵名', '形态名', False)
      {精灵名}(异色).png                  → ('精灵名', None, True)
      {精灵名}({形态名})(异色).png        → ('精灵名', '形态名', True)

    注意：此函数仅在 DB 中找不到对应记录时作为回退使用。
    DB 查询是主要的数据来源（规则 16：规范定义优先）。

    Args:
        filename: 文件名（含扩展名），如 '鸭吉吉(蓬松的样子).png'

    Returns:
        (pet_name, form_name, is_shiny) 三元组。
        解析失败时 form_name=None, is_shiny=False。
    """
    name = filename
    # 去除扩展名
    for ext in IMAGE_EXTS:
        if name.lower().endswith(ext):
            name = name[:-len(ext)]
            break

    # 检测异色标记
    is_shiny = False
    shiny_paren = f'({SHINY_MARKER})'
    if name.endswith(shiny_paren):
        is_shiny = True
        name = name[:-len(shiny_paren)]

    # 提取形态名：匹配最后一个括号组 {pet_name}({form_name})
    # 使用贪婪匹配确保 pet_name 包含可能的括号字符
    m = re.match(r'^(.+)\(([^)]+)\)$', name)
    if m:
        pet_name = m.group(1)
        form_name = m.group(2)
        # 如果 form_name 本身就是 "异色"，说明是异色标记而非形态名
        if form_name == SHINY_MARKER:
            return pet_name, None, True
        return pet_name, form_name, is_shiny

    return name, None, is_shiny


def generate_pinyin_name(pet_name: str, form_name: str, is_shiny: bool,
                         prefix: str = PREFIX_SPRITE,
                         extension: str = '.png') -> str:
    """根据精灵名和形态名生成拼音文件名。

    命名规则（与 update_bwiki_assets.py 完全一致）：
      - 无形态：  {prefix}{精灵拼音}{ext}
      - 有形态：  {prefix}{精灵拼音}_{形态拼音}{ext}
      - 异色：    上述文件名加 _yise 后缀（在 ext 之前）

    示例：
      generate_pinyin_name('迪莫', None, False)
        → 'JL_dimo.png'
      generate_pinyin_name('鸭吉吉', '蓬松的样子', False)
        → 'JL_yajiji_pengsongdeyangzi.png'
      generate_pinyin_name('恶魔叮', None, True)
        → 'JL_emoding_yise.png'
      generate_pinyin_name('刺盔虫', '本来的样子', True)
        → 'JL_cikuichong_benlaideyangzi_yise.png'

    Args:
        pet_name: 精灵中文名（如 '迪莫'）
        form_name: 形态中文名（如 '蓬松的样子'），无形态时传 None
        is_shiny: 是否为异色立绘
        prefix: 文件名前缀（'JL_' 精灵立绘 / 'JN_' 技能图标）
        extension: 文件扩展名（默认 '.png'）

    Returns:
        拼音文件名（如 'JL_dimo.png'）
    """
    pet_py = normalize_pinyin(pet_name)
    name = f'{prefix}{pet_py}'
    if form_name:
        form_py = normalize_pinyin(form_name)
        if form_py:
            name += f'_{form_py}'
    if is_shiny:
        name += SHINY_SUFFIX
    return name + extension


# ══════════════════════════════════════════════════════════════
# 数据库映射构建
# ══════════════════════════════════════════════════════════════

def build_sprite_db_map(cur: sqlite3.Cursor, logger: logging.Logger) -> dict:
    """从 pet_forms 表构建 文件名 → DB记录 的映射。

    遍历 sprite_local_path 和 shiny_sprite_local_path 字段，
    以文件 basename 为键，映射到 (db_id, pet_name, form_name, is_shiny, field_name)。

    这样在扫描目录时，可以直接通过文件名反查 DB 中的精灵名和形态名，
    无需依赖文件名解析（文件名可能因形态后缀缺失而不完整）。

    Returns:
        {filename: (db_id, pet_name, form_name, is_shiny, field_name)}
        field_name 为 'sprite_local_path' 或 'shiny_sprite_local_path'
    """
    db_map = {}

    # 普通立绘
    cur.execute(
        'SELECT id, pet_name, form_name, sprite_local_path '
        'FROM pet_forms '
        'WHERE sprite_local_path IS NOT NULL AND sprite_local_path != ""'
    )
    for row in cur.fetchall():
        path = row['sprite_local_path']
        basename = os.path.basename(path)
        if basename in db_map:
            logger.debug(f'  重复文件名（跳过后一条）: {basename} '
                        f'(id={row["id"]} 与 id={db_map[basename][0]} 冲突)')
            continue
        db_map[basename] = (
            row['id'], row['pet_name'], row['form_name'],
            False, 'sprite_local_path'
        )

    # 异色立绘
    cur.execute(
        'SELECT id, pet_name, form_name, shiny_sprite_local_path '
        'FROM pet_forms '
        'WHERE shiny_sprite_local_path IS NOT NULL AND shiny_sprite_local_path != ""'
    )
    for row in cur.fetchall():
        path = row['shiny_sprite_local_path']
        basename = os.path.basename(path)
        if basename in db_map:
            logger.debug(f'  重复文件名（跳过后一条）: {basename} '
                        f'(id={row["id"]} 与 id={db_map[basename][0]} 冲突)')
            continue
        db_map[basename] = (
            row['id'], row['pet_name'], row['form_name'],
            True, 'shiny_sprite_local_path'
        )

    logger.info(f'  DB 映射构建完成: {len(db_map)} 条记录')
    return db_map


def build_skill_db_map(cur: sqlite3.Cursor, logger: logging.Logger) -> dict:
    """从 skills 表构建 文件名 → DB记录 的映射。

    旧命名格式的 icon_local_path 存储的是中文名路径（如 'assets/icons/skills/放电.png'），
    需要迁移为拼音格式 'assets/icons/skills/JN_fangdian.png'。

    Returns:
        {filename: (skill_id, skill_name, icon_local_path)}
    """
    db_map = {}

    cur.execute(
        'SELECT id, name, icon_local_path FROM skills '
        'WHERE icon_local_path IS NOT NULL AND icon_local_path != ""'
    )
    for row in cur.fetchall():
        path = row['icon_local_path']
        basename = os.path.basename(path)
        db_map[basename] = (row['id'], row['name'], path)

    logger.info(f'  技能 DB 映射构建完成: {len(db_map)} 条记录')
    return db_map


# ══════════════════════════════════════════════════════════════
# 迁移核心逻辑
# ══════════════════════════════════════════════════════════════

def is_pinyin_named(filename: str, prefix: str) -> bool:
    """判断文件名是否已是拼音格式（以指定前缀开头）。

    拼音命名的文件以 JL_ / JN_ 前缀开头，无需迁移。
    """
    return filename.startswith(prefix)


def migrate_sprites(cur: sqlite3.Cursor, logger: logging.Logger,
                    dry_run: bool) -> dict:
    """迁移 sprites/pets/ 目录下的中文命名文件为拼音格式。

    流程：
    1. 从 DB 构建 文件名 → (pet_name, form_name, is_shiny) 映射
    2. 扫描目录下所有 .png / .webp 文件
    3. 对每个中文命名文件：
       a. 优先从 DB 映射获取 pet_name / form_name
       b. DB 未命中时回退到文件名解析
       c. 生成拼音文件名
       d. 目标文件已存在则跳过并警告
       e. 执行重命名
       f. 收集 DB 更新（sprite_local_path / shiny_sprite_local_path）
    4. 所有 DB 更新在单事务中执行（异常 ROLLBACK）

    Returns:
        统计字典 {renamed, skipped, failed, db_updates, db_skipped}
    """
    stats = {'renamed': 0, 'skipped': 0, 'failed': 0,
             'db_updates': 0, 'db_skipped': 0}

    # 构建 DB 映射
    db_map = build_sprite_db_map(cur, logger)

    # 扫描目录
    if not os.path.isdir(SPRITES_DIR):
        logger.warning(f'  立绘目录不存在: {SPRITES_DIR}')
        return stats

    files = sorted([
        f for f in os.listdir(SPRITES_DIR)
        if f.lower().endswith(IMAGE_EXTS)
    ])
    logger.info(f'  扫描到 {len(files)} 个图片文件')

    # 收集 DB 更新：[(new_path, db_id, field_name), ...]
    db_updates = []
    # 收集重命名操作：[(old_path, new_path), ...]
    rename_ops = []

    for filename in files:
        # 已是拼音命名，跳过
        if is_pinyin_named(filename, PREFIX_SPRITE):
            stats['skipped'] += 1
            continue

        # 优先从 DB 获取精灵名和形态名
        db_record = db_map.get(filename)
        if db_record:
            db_id, pet_name, form_name, is_shiny, field_name = db_record
            logger.debug(f'  DB 命中: {filename} → '
                        f'pet={pet_name}, form={form_name}, shiny={is_shiny}')
        else:
            # DB 未命中，回退到文件名解析
            pet_name, form_name, is_shiny = parse_chinese_filename(filename)
            db_id = None
            field_name = None
            logger.debug(f'  DB 未命中，文件名解析: {filename} → '
                        f'pet={pet_name}, form={form_name}, shiny={is_shiny}')

        # 生成拼音文件名
        ext = os.path.splitext(filename)[1]
        new_filename = generate_pinyin_name(
            pet_name, form_name, is_shiny,
            prefix=PREFIX_SPRITE, extension=ext
        )

        old_path = os.path.join(SPRITES_DIR, filename)
        new_path = os.path.join(SPRITES_DIR, new_filename)

        # 目标文件已存在：跳过并警告
        if os.path.exists(new_path) and old_path != new_path:
            logger.warning(
                f'  目标文件已存在，跳过: {filename} → {new_filename}'
                f'（目标路径已被占用）'
            )
            stats['skipped'] += 1
            continue

        # 源和目标相同（文件名解析后与原名一致）
        if old_path == new_path:
            stats['skipped'] += 1
            continue

        rename_ops.append((old_path, new_path, filename, new_filename))
        logger.info(f'  {filename} → {new_filename}')

        # 收集 DB 更新
        if db_id is not None and field_name is not None:
            new_rel_path = f'assets/sprites/pets/{new_filename}'
            db_updates.append((new_rel_path, db_id, field_name))
        else:
            stats['db_skipped'] += 1

    # 执行文件重命名
    if not dry_run:
        for old_path, new_path, old_name, new_name in rename_ops:
            try:
                os.rename(old_path, new_path)
                stats['renamed'] += 1
            except OSError as e:
                logger.error(f'  重命名失败: {old_name} → {new_name}: {e}')
                stats['failed'] += 1
                # 从 DB 更新列表中移除失败的记录
                db_updates = [
                    u for u in db_updates
                    if os.path.basename(u[0]) != new_name
                ]
    else:
        stats['renamed'] = len(rename_ops)
        logger.info(f'  [DRY-RUN] 将重命名 {len(rename_ops)} 个文件')

    # 单事务执行 DB 更新
    if db_updates and not dry_run:
        logger.info(f'  更新 DB 路径字段（{len(db_updates)} 条）...')
        try:
            cur.execute('BEGIN')
            for new_path, db_id, field_name in db_updates:
                cur.execute(
                    f'UPDATE pet_forms SET {field_name}=? WHERE id=?',
                    (new_path, db_id)
                )
            # 注意：事务提交由调用方统一执行
            stats['db_updates'] = len(db_updates)
            logger.info(f'  DB 更新已暂存（待事务提交）')
        except Exception as e:
            cur.execute('ROLLBACK')
            logger.error(f'  DB 更新失败，已回滚: {e}')
            stats['db_updates'] = 0
    elif db_updates and dry_run:
        stats['db_updates'] = len(db_updates)
        logger.info(f'  [DRY-RUN] 将更新 {len(db_updates)} 条 DB 记录')

    return stats


def migrate_skill_icons(cur: sqlite3.Cursor, logger: logging.Logger,
                        dry_run: bool) -> dict:
    """迁移 icons/skills/ 目录下的中文命名文件为拼音格式。

    旧命名：{技能名}.png（如 '放电.png'）
    新命名：JN_{技能拼音}.png（如 'JN_fangdian.png'）

    技能图标目录通常已完成拼音迁移（update_bwiki_assets.py 下载时即使用拼音命名），
    此函数作为安全网检查并迁移遗漏的中文名文件。

    Returns:
        统计字典 {renamed, skipped, failed, db_updates}
    """
    stats = {'renamed': 0, 'skipped': 0, 'failed': 0, 'db_updates': 0}

    # 构建 DB 映射
    db_map = build_skill_db_map(cur, logger)

    # 扫描目录
    if not os.path.isdir(ICONS_SKILL_DIR):
        logger.warning(f'  技能图标目录不存在: {ICONS_SKILL_DIR}')
        return stats

    files = sorted([
        f for f in os.listdir(ICONS_SKILL_DIR)
        if f.lower().endswith(IMAGE_EXTS)
    ])
    logger.info(f'  扫描到 {len(files)} 个图标文件')

    db_updates = []
    rename_ops = []

    for filename in files:
        # 已是拼音命名，跳过
        if is_pinyin_named(filename, PREFIX_SKILL):
            stats['skipped'] += 1
            continue

        # 从 DB 获取技能名
        db_record = db_map.get(filename)
        if db_record:
            skill_id, skill_name, old_path = db_record
            logger.debug(f'  DB 命中: {filename} → skill={skill_name}')
        else:
            # DB 未命中，用文件名（去扩展名）作为技能名
            skill_name = os.path.splitext(filename)[0]
            skill_id = None
            logger.debug(f'  DB 未命中，使用文件名: {filename} → {skill_name}')

        # 生成拼音文件名
        ext = os.path.splitext(filename)[1]
        skill_py = normalize_pinyin(skill_name)
        new_filename = f'{PREFIX_SKILL}{skill_py}{ext}'

        old_path = os.path.join(ICONS_SKILL_DIR, filename)
        new_path = os.path.join(ICONS_SKILL_DIR, new_filename)

        # 目标文件已存在：跳过并警告
        if os.path.exists(new_path) and old_path != new_path:
            logger.warning(
                f'  目标文件已存在，跳过: {filename} → {new_filename}'
            )
            stats['skipped'] += 1
            continue

        if old_path == new_path:
            stats['skipped'] += 1
            continue

        rename_ops.append((old_path, new_path, filename, new_filename))
        logger.info(f'  {filename} → {new_filename}')

        # 收集 DB 更新
        if skill_id is not None:
            new_rel_path = f'assets/icons/skills/{new_filename}'
            db_updates.append((new_rel_path, skill_id))
        else:
            logger.warning(f'  无 DB 记录，仅重命名文件: {filename}')

    # 执行文件重命名
    if not dry_run:
        for old_path, new_path, old_name, new_name in rename_ops:
            try:
                os.rename(old_path, new_path)
                stats['renamed'] += 1
            except OSError as e:
                logger.error(f'  重命名失败: {old_name} → {new_name}: {e}')
                stats['failed'] += 1
                db_updates = [
                    u for u in db_updates
                    if os.path.basename(u[0]) != new_name
                ]
    else:
        stats['renamed'] = len(rename_ops)
        logger.info(f'  [DRY-RUN] 将重命名 {len(rename_ops)} 个文件')

    # 单事务执行 DB 更新
    if db_updates and not dry_run:
        logger.info(f'  更新 skills.icon_local_path（{len(db_updates)} 条）...')
        try:
            cur.execute('BEGIN')
            for new_path, skill_id in db_updates:
                cur.execute(
                    'UPDATE skills SET icon_local_path=? WHERE id=?',
                    (new_path, skill_id)
                )
            stats['db_updates'] = len(db_updates)
            logger.info(f'  DB 更新已暂存（待事务提交）')
        except Exception as e:
            cur.execute('ROLLBACK')
            logger.error(f'  DB 更新失败，已回滚: {e}')
            stats['db_updates'] = 0
    elif db_updates and dry_run:
        stats['db_updates'] = len(db_updates)
        logger.info(f'  [DRY-RUN] 将更新 {len(db_updates)} 条 DB 记录')

    return stats


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='将 assets/ 下的中文命名图片文件迁移为拼音格式'
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）'
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='预览模式：只显示将要重命名的文件，不实际执行'
    )
    parser.add_argument(
        '--only', choices=['sprites', 'skills'], default=None,
        help='只迁移指定类型：sprites（精灵立绘）或 skills（技能图标）'
    )
    parser.add_argument(
        '-v', '--verbose', action='store_true',
        help='DEBUG 级别日志'
    )
    args = parser.parse_args()

    logger = setup_logging(verbose=args.verbose,
                           logger_name='migrate_assets_to_pinyin')
    start_time = time.time()

    logger.info('=' * 60)
    logger.info(f'migrate_assets_to_pinyin.py 启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'立绘目录: {SPRITES_DIR}')
    logger.info(f'技能图标目录: {ICONS_SKILL_DIR}')
    logger.info(f'参数: dry_run={args.dry_run}, only={args.only}')
    logger.info('=' * 60)

    # 前置检查
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    # 数据库备份提示
    logger.info('提示：建议在迁移前运行 backup_db.py 备份数据库')
    logger.info('      python tools/backup_db.py')

    # 连接数据库
    conn = sqlite3.connect(args.db, timeout=30)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    try:
        all_stats = {}

        # 阶段 1：精灵立绘迁移
        if not args.only or args.only == 'sprites':
            logger.info('-' * 40)
            logger.info('阶段 1：精灵立绘命名迁移（sprites/pets/）')
            logger.info(f'  命名规则: {{中文名}}.png → JL_{{拼音}}.png')
            stats = migrate_sprites(cur, logger, args.dry_run)
            all_stats['sprites'] = stats
            logger.info(
                f'  立绘迁移完成: 重命名 {stats["renamed"]}, '
                f'跳过 {stats["skipped"]}, 失败 {stats["failed"]}, '
                f'DB 更新 {stats["db_updates"]}'
            )

        # 阶段 2：技能图标迁移
        if not args.only or args.only == 'skills':
            logger.info('-' * 40)
            logger.info('阶段 2：技能图标命名迁移（icons/skills/）')
            logger.info(f'  命名规则: {{中文名}}.png → JN_{{拼音}}.png')
            stats = migrate_skill_icons(cur, logger, args.dry_run)
            all_stats['skills'] = stats
            logger.info(
                f'  技能图标迁移完成: 重命名 {stats["renamed"]}, '
                f'跳过 {stats["skipped"]}, 失败 {stats["failed"]}, '
                f'DB 更新 {stats["db_updates"]}'
            )

        # 提交事务（所有阶段的 DB 更新统一提交）
        if not args.dry_run:
            conn.commit()
            logger.info('数据库事务已提交（所有 DB 更新生效）')

    except Exception as e:
        conn.rollback()
        logger.error(f'迁移过程出错，已回滚 DB 事务: {e}')
        raise
    finally:
        conn.close()

    # 汇总
    elapsed = time.time() - start_time
    logger.info('-' * 40)
    logger.info('统计报告')
    for category, stats in all_stats.items():
        logger.info(f'  [{category}]')
        for key, val in stats.items():
            logger.info(f'    {key}: {val}')
    logger.info(f'总耗时: {elapsed:.1f}s')
    logger.info('=' * 60)
    logger.info('任务完成')

    if args.dry_run:
        logger.info('（DRY-RUN 模式：未实际执行任何操作）')


if __name__ == '__main__':
    main()
