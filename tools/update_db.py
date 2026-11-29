"""
数据库更新脚本：从 pet_forms 表的 bwiki_link 字段提取链接信息，
解析后按需写入数据库。

设计原则：
- **从已有的 bwiki_link 字段读取**，不做网络抓取
- **严格保护** pokedex_no / pet_name / form_name 三个字段，任何 UPDATE 语句都不包含它们
- **不处理** sprite_url / shiny_sprite_url / icon_url 字段（相关代码已移除）
- **预留解析函数** parse_bwiki_link()：你可以根据业务需求修改 URL 解析逻辑
- **预留写入函数** apply_parsed_data()：你可以根据业务需求修改写入哪些字段
- 完善的事务管理：单一事务 + 异常自动回滚
- 详细的日志记录：控制台 + tools/update_db.log

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
自定义指南（如何修改以适应你的业务需求）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. 修改「解析逻辑」→ 编辑 parse_bwiki_link() 函数体
   - 入参：bwiki_link 字段的原始值（str 或 None）
   - 出参：dict，包含你需要的解析字段（默认返回 page_name / domain / path）

2. 修改「写入逻辑」→ 编辑 apply_parsed_data() 函数体
   - 入参：cursor（sqlite3.Cursor，已开启事务）、row_id（int）、parsed（dict）
   - 出参：updated 列的列表（用于日志输出）
   - 示例：
       cur.execute('UPDATE pet_forms SET some_column=? WHERE id=?', (value, row_id))
       return ['some_column']

3. 默认行为（不做任何修改）：
   - 仅解析并记录到日志，不执行 UPDATE
   - 适合初次运行验证解析结果

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

用法：
    python tools/update_db.py [--db DB_PATH] [--dry-run]
"""
import argparse
import logging
import os
import sqlite3
import sys
import time
from datetime import datetime
from urllib.parse import unquote, urlparse


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

# 默认数据库路径（权威开发库 .dev_data/）
DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# 日志文件路径（与脚本同目录）
LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'update_db.log'
)


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：同时输出到控制台和文件（追加模式）。"""
    logger = logging.getLogger('update_db')
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()

    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S'
    )

    # 控制台 handler
    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setLevel(logging.DEBUG if verbose else logging.INFO)
    console_handler.setFormatter(fmt)
    logger.addHandler(console_handler)

    # 文件 handler
    try:
        file_handler = logging.FileHandler(LOG_PATH, encoding='utf-8')
        file_handler.setLevel(logging.DEBUG)
        file_handler.setFormatter(fmt)
        logger.addHandler(file_handler)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {LOG_PATH}: {e}，仅输出到控制台')

    return logger


# ══════════════════════════════════════════════════════════════
# ★ 解析函数（按你的业务需求修改这里）
# ══════════════════════════════════════════════════════════════

def parse_bwiki_link(url: str | None) -> dict | None:
    """解析单个 bwiki_link，提取所需信息。

    当前默认行为：
    - 从 URL 中提取域名、路径、页面名（URL 解码后的中文名）
    - bwiki_link 为 None 时返回 None（跳过该行）

    你可以修改此函数来提取更多信息，例如：
    - 从页面名中拆分出精灵名和形态名
    - 提取精灵编号（如果 URL 中包含）
    - 生成 API 请求 URL

    Args:
        url: bwiki_link 字段的原始值（如 "https://wiki.biligame.com/rocom/%E8%BF%AA%E8%8E%AB"）

    Returns:
        dict: {'domain': ..., 'path': ..., 'page_name': ...}
        None: url 为空时返回，表示跳过该行
    """
    if not url:
        return None

    try:
        parsed = urlparse(url)
        # 提取路径部分（去除首尾斜杠）
        raw_path = parsed.path.strip('/')
        # 拆分路径层级，例如 'rocom/迪莫' → ['rocom', '迪莫']
        path_parts = [unquote(p) for p in raw_path.split('/') if p]
        # 最后一段通常是精灵页面名
        page_name = path_parts[-1] if path_parts else ''

        return {
            'domain': parsed.netloc,          # wiki.biligame.com
            'path': '/'.join(path_parts),      # rocom/迪莫
            'page_name': page_name,            # 迪莫
        }
    except Exception as e:
        # 解析失败时返回部分信息，方便排查
        return {
            'domain': '',
            'path': '',
            'page_name': '',
            '_parse_error': str(e),
        }


# ══════════════════════════════════════════════════════════════
# ★ 写入函数（按你的业务需求修改这里）
# ══════════════════════════════════════════════════════════════

def apply_parsed_data(cur: sqlite3.Cursor, row_id: int,
                      parsed: dict | None, logger: logging.Logger) -> list:
    """将解析结果写入数据库。

    **重要**：当前为占位实现，仅记录解析结果到日志，不修改数据库。
    当你确定需要写入哪些字段后，按下面的模板修改：

    ┌─────────────────────────────────────────────────────────┐
    │ 写入模板示例（取消注释即可启用）：                       │
    │                                                         │
    │   if parsed and 'page_name' in parsed:                  │
    │       cur.execute(                                      │
    │           'UPDATE pet_forms SET bwiki_page_name=?      │
    │            WHERE id=?',                                 │
    │           (parsed['page_name'], row_id)                 │
    │       )                                                 │
    │       return ['bwiki_page_name']                        │
    │                                                         │
    │ 注意：UPDATE 语句中绝对不能包含 pokedex_no、            │
    │       pet_name、form_name 字段！                        │
    └─────────────────────────────────────────────────────────┘

    Args:
        cur: 已开启事务的 SQLite 游标。
        row_id: pet_forms 表的 id 主键值。
        parsed: parse_bwiki_link() 返回的解析结果字典，None 表示无链接跳过。
        logger: 日志记录器。

    Returns:
        list: 被更新的列名列表（用于日志输出；空列表 = 未更新任何列）。
    """
    # ── 默认占位实现：仅记录，不写入 ──
    if parsed is None:
        logger.debug(f'  id={row_id} bwiki_link 为空，跳过')
        return []

    # 有解析错误时记录警告
    if '_parse_error' in parsed:
        logger.warning(f'  id={row_id} URL 解析异常: {parsed["_parse_error"]}')
        return []

    # 正常解析成功：记录到日志
    logger.debug(
        f'  id={row_id} 解析成功: page_name={parsed.get("page_name", "")}, '
        f'domain={parsed.get("domain", "")}'
    )
    return []  # 当前未写入任何列


# ══════════════════════════════════════════════════════════════
# 错误分类（用于日志和报告）
# ══════════════════════════════════════════════════════════════

class ErrorStats:
    """错误统计容器。"""
    def __init__(self):
        self.empty_link = 0       # bwiki_link 为空
        self.parse_error = 0      # URL 解析异常
        self.write_error = 0      # 数据库写入异常
        self.unknown_error = 0    # 其他未知异常


# ══════════════════════════════════════════════════════════════
# 数据库更新引擎（事务管理）
# ══════════════════════════════════════════════════════════════

def run_update(db_path: str, logger: logging.Logger,
               dry_run: bool = False) -> tuple:
    """读取 pet_forms 表，逐行解析 bwiki_link 并写入数据库。

    **安全保证**：
    - 全程在单一事务中执行，异常自动 ROLLBACK
    - 仅查询 bwiki_link，不读取或修改 pokedex_no / pet_name / form_name
    - 实际写入行为取决于 apply_parsed_data() 的实现

    Args:
        db_path: SQLite 数据库文件路径。
        logger: 日志记录器。
        dry_run: True=回滚不写入，False=正式提交。

    Returns:
        (total_rows, processed_count, error_stats, elapsed_seconds)
    """
    if not os.path.exists(db_path):
        raise FileNotFoundError(f'数据库文件不存在: {db_path}')

    conn = sqlite3.connect(db_path)
    conn.isolation_level = None   # 手动事务
    cur = conn.cursor()
    errors = ErrorStats()
    processed = 0
    total = 0

    try:
        # ── 开启事务 ──
        cur.execute('BEGIN')
        logger.info('已开启数据库事务')

        # ── 读取所有记录 ──
        # 只读取 id + bwiki_link，不读取 pokedex_no / pet_name / form_name
        # 这样从根源上保证这些字段不会被修改
        rows = cur.execute(
            'SELECT id, bwiki_link FROM pet_forms ORDER BY id'
        ).fetchall()
        total = len(rows)
        logger.info(f'待处理记录: {total} 条')

        # ── 逐条处理 ──
        for row_id, bwiki_link in rows:
            try:
                # 第1步：解析 bwiki_link
                parsed = parse_bwiki_link(bwiki_link)
                if parsed is None:
                    errors.empty_link += 1
                    logger.debug(f'  id={row_id} bwiki_link 为空，跳过')
                    continue
                if '_parse_error' in parsed:
                    errors.parse_error += 1

                # 第2步：写入数据库（当前为占位实现）
                updated_cols = apply_parsed_data(cur, row_id, parsed, logger)
                processed += 1

            except sqlite3.Error as e:
                errors.write_error += 1
                logger.error(f'  id={row_id} SQL 写入异常: {e}')
                raise  # SQL 错误直接中断事务

            except Exception as e:
                errors.unknown_error += 1
                logger.error(f'  id={row_id} 未知异常: {e}')
                # 未知异常也中断，保证数据一致性
                raise

        # ── 提交或回滚 ──
        if dry_run:
            cur.execute('ROLLBACK')
            logger.info('DRY-RUN 模式：已回滚所有更新，数据库未变更')
        else:
            cur.execute('COMMIT')
            logger.info('已提交事务，更新生效')

    except Exception:
        # 任何未捕获的异常：尝试回滚
        try:
            cur.execute('ROLLBACK')
            logger.error('发生异常，已回滚事务')
        except sqlite3.Error as rollback_err:
            logger.error(f'回滚失败: {rollback_err}')
        raise
    finally:
        conn.close()

    return total, processed, errors


# ══════════════════════════════════════════════════════════════
# 前置检查
# ══════════════════════════════════════════════════════════════

def pre_check(db_path: str, logger: logging.Logger) -> bool:
    """执行前置检查，确保环境就绪。

    Returns:
        True = 检查通过，可以继续。
        False = 检查失败，应终止。
    """
    # 1. 数据库文件是否存在
    if not os.path.exists(db_path):
        logger.error(f'数据库文件不存在: {db_path}')
        return False
    logger.info(f'数据库文件: {db_path}')
    logger.info(f'文件大小: {os.path.getsize(db_path):,} 字节')

    # 2. 连接测试
    try:
        conn = sqlite3.connect(db_path)
        cur = conn.cursor()
        cur.execute('SELECT 1')
        conn.close()
        logger.info('数据库连接测试: 通过')
    except sqlite3.Error as e:
        logger.error(f'数据库连接失败: {e}')
        return False

    # 3. pet_forms 表是否存在
    try:
        conn = sqlite3.connect(db_path)
        cur = conn.cursor()
        cur.execute(
            "SELECT count(*) FROM sqlite_master "
            "WHERE type='table' AND name='pet_forms'"
        )
        if cur.fetchone()[0] == 0:
            logger.error("pet_forms 表不存在，请先运行 import_pet_forms.py")
            conn.close()
            return False
        logger.info('pet_forms 表: 存在')

        # 4. 确认保护字段存在（防止误操作）
        cur.execute('PRAGMA table_info(pet_forms)')
        cols = {row[1] for row in cur.fetchall()}
        required = {'pokedex_no', 'pet_name', 'form_name', 'bwiki_link'}
        missing = required - cols
        if missing:
            logger.error(f'pet_forms 缺少必需列: {missing}')
            conn.close()
            return False
        logger.info(f'必需列检查: 通过（4/4）')

        # 5. 记录统计
        total = cur.execute('SELECT COUNT(*) FROM pet_forms').fetchone()[0]
        has_link = cur.execute(
            'SELECT COUNT(*) FROM pet_forms WHERE bwiki_link IS NOT NULL'
        ).fetchone()[0]
        no_link = total - has_link
        logger.info(f'pet_forms 总数: {total}，有链接: {has_link}，无链接: {no_link}')
        conn.close()

    except sqlite3.Error as e:
        logger.error(f'表结构检查失败: {e}')
        return False

    return True


# ══════════════════════════════════════════════════════════════
# 主函数
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='从 pet_forms.bwiki_link 提取信息并更新数据库',
        epilog='详细使用指南见脚本头部注释'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true',
                        help='试运行：解析但不写入数据库')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='输出 DEBUG 级别日志')
    args = parser.parse_args()

    # ── 初始化日志 ──
    logger = setup_logging(verbose=args.verbose)
    logger.info('=' * 60)
    logger.info(f'update_db.py 启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'dry-run: {args.dry_run}')

    # ── 前置检查 ──
    logger.info('-' * 40)
    logger.info('阶段 0：前置检查')
    if not pre_check(args.db, logger):
        logger.error('前置检查未通过，终止执行')
        sys.exit(1)

    # ── 执行更新 ──
    logger.info('-' * 40)
    logger.info('阶段 1：解析 bwiki_link 并更新数据库')

    start_time = time.time()
    try:
        total, processed, errors = run_update(
            args.db, logger, dry_run=args.dry_run
        )
    except FileNotFoundError as e:
        logger.error(f'文件错误: {e}')
        sys.exit(1)
    except sqlite3.Error as e:
        logger.error(f'数据库错误（事务已回滚）: {e}')
        sys.exit(1)
    except Exception as e:
        logger.error(f'未预期错误（事务已回滚）: {e}')
        sys.exit(1)
    elapsed = time.time() - start_time

    # ── 统计报告 ──
    logger.info('-' * 40)
    logger.info('阶段 2：统计报告')
    logger.info(f'总行数:    {total}')
    logger.info(f'已处理:    {processed}')
    logger.info(f'跳过原因:')
    logger.info(f'  - 无链接:   {errors.empty_link}')
    logger.info(f'  - 解析异常: {errors.parse_error}')
    logger.info(f'  - 写入异常: {errors.write_error}')
    logger.info(f'  - 未知异常: {errors.unknown_error}')
    logger.info(f'总耗时:    {elapsed:.2f}s')
    logger.info(f'处理速度:  {processed / elapsed:.0f} 条/s' if elapsed > 0 else 'N/A')

    logger.info('=' * 60)
    logger.info('任务完成')
    sys.exit(0)


if __name__ == '__main__':
    main()