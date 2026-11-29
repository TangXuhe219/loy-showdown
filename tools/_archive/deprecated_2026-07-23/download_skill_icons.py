"""技能图标下载脚本：从 skills.icon_url 下载到 assets/icons/skills/{name}.png。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
工作流程
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. 连接 SQLite，读取所有技能的 id / name / icon_url
2. 逐个下载 icon_url → assets/icons/skills/{name}.png
   - 本地已存在且 size > 0 跳过（除非 --force）
   - 567（防盗链）/ 5xx：指数退避 2s/4s/8s + 抖动重试
   - 404 / 429：跳过不中断
3. 下载结果在单事务中写回 skills.icon_local_path（异常 ROLLBACK）
4. 日志记录开始/结束/处理数/成功失败计数/总耗时

文件命名规则：按技能名命名（而非 skill_id），
icon_local_path 存相对路径 assets/icons/skills/{name}.png。

依赖：
    pip install requests

用法：
    python tools/download_skill_icons.py [--db DB_PATH] [--force]
                                         [--delay 1] [--jitter 1]
                                         [--dry-run]
"""
import argparse
import logging
import os
import random
import sqlite3
import sys
import time
from datetime import datetime

try:
    import requests
except ImportError:
    print('请安装依赖: pip install requests', file=sys.stderr)
    sys.exit(1)


# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'loy_showdown.sqlite',
)

PROJECT_ROOT = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), '..'
))
ICONS_SKILL_DIR = os.path.join(PROJECT_ROOT, 'assets', 'icons', 'skills')

LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'download_skill_icons.log'
)

# 复用 Bwiki 防盗链 Headers
HEADERS = {
    'User-Agent': ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                   '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'),
    'Accept': 'image/webp,image/apng,image/*,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': 'https://wiki.biligame.com/rocom/%E7%B2%BE%E7%81%B5%E5%9B%BE%E9%89%B4',
    'Cache-Control': 'no-cache',
}


def setup_logger() -> logging.Logger:
    """配置日志：同时输出到文件和控制台。"""
    logger = logging.getLogger('skill_icons')
    logger.setLevel(logging.DEBUG)
    logger.handlers.clear()

    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(message)s', '%H:%M:%S'
    )

    fh = logging.FileHandler(LOG_PATH, encoding='utf-8')
    fh.setLevel(logging.DEBUG)
    fh.setFormatter(fmt)
    logger.addHandler(fh)

    ch = logging.StreamHandler(sys.stdout)
    ch.setLevel(logging.INFO)
    ch.setFormatter(fmt)
    logger.addHandler(ch)

    return logger


def download_one(session: requests.Session, url: str, dest: str, force: bool,
                 delay: float, jitter: float,
                 logger: logging.Logger) -> bool:
    """下载单个图标到 dest，带重试和退避。

    使用传入的 [session] 持久化连接（复用 cookie / TLS 会话 / 完整 Headers），
    降低被 Bwiki 防盗链拦截的概率。

    Returns:
        True=下载成功或已存在；False=失败/跳过。
    """
    # 断点续传：本地已存在且 size > 0 跳过
    if os.path.exists(dest) and not force:
        if os.path.getsize(dest) > 0:
            logger.debug(f'  跳过（已存在）: {os.path.basename(dest)}')
            return True
        # size == 0 视为损坏，重新下载

    os.makedirs(os.path.dirname(dest), exist_ok=True)

    # 指数退避：2s / 4s / 8s + 抖动
    backoff = [2, 4, 8]
    for attempt in range(len(backoff) + 1):
        try:
            r = session.get(url, timeout=60)
            code = r.status_code
            # 404 / 429 直接跳过，不重试
            if code in (404, 429):
                logger.warning(f'  HTTP {code} 跳过: {os.path.basename(dest)}')
                return False
            r.raise_for_status()
            with open(dest, 'wb') as f:
                f.write(r.content)
            size = os.path.getsize(dest)
            if size == 0:
                raise ValueError('下载文件大小为0')
            logger.debug(f'  下载成功: {os.path.basename(dest)} ({size:,} 字节)')
            return True
        except requests.HTTPError as e:
            resp_code = e.response.status_code if e.response else 0
            if attempt < len(backoff):
                # 567（防盗链）/ 5xx 指数退避 + 抖动
                wait = backoff[attempt] + random.uniform(0, jitter)
                logger.debug(
                    f'  HTTP {resp_code} [{attempt + 1}/{len(backoff) + 1}]: '
                    f'{wait:.1f}s 后重试 - {os.path.basename(dest)}'
                )
                time.sleep(wait)
            else:
                logger.warning(
                    f'  下载失败（{len(backoff) + 1}次重试）: '
                    f'{os.path.basename(dest)} - HTTP {resp_code}'
                )
                return False
        except requests.RequestException as e:
            if attempt < len(backoff):
                wait = backoff[attempt] + random.uniform(0, jitter)
                logger.debug(
                    f'  网络异常 [{attempt + 1}/{len(backoff) + 1}]: '
                    f'{wait:.1f}s 后重试 - {e}'
                )
                time.sleep(wait)
            else:
                logger.warning(f'  下载失败（网络）: {os.path.basename(dest)} - {e}')
                return False

    return False


def main():
    parser = argparse.ArgumentParser(description='下载技能图标到 assets/icons/skills/')
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--force', action='store_true', help='强制重新下载已存在的文件')
    parser.add_argument('--delay', type=float, default=1.0, help='请求间隔基准秒数')
    parser.add_argument('--jitter', type=float, default=1.0, help='随机抖动秒数（delay ~ delay+jitter）')
    parser.add_argument('--dry-run', action='store_true', help='只预览不实际下载/写库')
    args = parser.parse_args()

    logger = setup_logger()
    start_time = time.time()

    logger.info('=' * 60)
    logger.info('技能图标下载脚本启动')
    logger.info(f'数据库: {args.db}')
    logger.info(f'图标目录: {ICONS_SKILL_DIR}')
    logger.info(f'参数: force={args.force} delay={args.delay} jitter={args.jitter} dry_run={args.dry_run}')
    logger.info('=' * 60)

    # 检查数据库
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    # 数据库备份（下载失败时可用 restore_db.py 回滚）
    try:
        from backup_db import backup_db
        backup_db(args.db, logger)
    except Exception as e:
        logger.warning(f'数据库备份失败（不阻断下载）: {e}')

    os.makedirs(ICONS_SKILL_DIR, exist_ok=True)

    # 持久化 Session：复用 cookie / TLS 会话 / 完整 Headers，绕过 Bwiki 防盗链
    session = requests.Session()
    session.headers.update(HEADERS)
    # 预热：先访问 Referer 页面建立 cookie，降低后续 567 拦截率
    try:
        logger.info('预热 Session（访问 Referer 页面）...')
        session.get('https://wiki.biligame.com/rocom/%E7%B2%BE%E7%81%B5%E5%9B%BE%E9%89%B4', timeout=30)
    except requests.RequestException as e:
        logger.warning(f'预热失败（不影响后续下载）: {e}')

    # 读取所有技能
    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    try:
        cur.execute('SELECT id, name, icon_url FROM skills ORDER BY id')
        skills = cur.fetchall()
    except sqlite3.OperationalError as e:
        logger.error(f'查询 skills 表失败: {e}')
        logger.error('请确认 skills 表有 icon_url / icon_local_path 字段')
        conn.close()
        sys.exit(1)

    total = len(skills)
    logger.info(f'待处理技能数: {total}')

    success_count = 0
    skip_count = 0
    fail_count = 0
    # 收集下载结果用于单事务写回
    updates = []  # [(id, local_path), ...]

    for i, row in enumerate(skills, 1):
        skill_id = row['id']
        name = row['name']
        icon_url = row['icon_url']

        if not icon_url:
            logger.warning(f'[{i}/{total}] id={skill_id} {name} 无 icon_url，跳过')
            fail_count += 1
            continue

        # 文件名按技能名命名
        dest = os.path.join(ICONS_SKILL_DIR, f'{name}.png')
        rel_path = f'assets/icons/skills/{name}.png'

        logger.info(f'[{i}/{total}] {name}')

        if args.dry_run:
            logger.info(f'  [DRY-RUN] 将下载 → {dest}')
            continue

        ok = download_one(
            session, icon_url, dest, args.force, args.delay, args.jitter, logger
        )
        if ok:
            success_count += 1
            updates.append((rel_path, skill_id))
        else:
            fail_count += 1

        # 随机延迟（delay ~ delay+jitter 秒）
        if i < total:
            wait = args.delay + random.uniform(0, args.jitter)
            time.sleep(wait)

    # 单事务写回 icon_local_path
    if updates and not args.dry_run:
        logger.info(f'写回 icon_local_path（{len(updates)} 条）...')
        try:
            cur.execute('BEGIN')
            cur.executemany(
                'UPDATE skills SET icon_local_path = ? WHERE id = ?',
                updates,
            )
            conn.commit()
            logger.info('数据库写入完成（单事务提交）')
        except Exception as e:
            conn.rollback()
            logger.error(f'数据库写入失败，已回滚: {e}')

    conn.close()

    elapsed = time.time() - start_time
    logger.info('=' * 60)
    logger.info('下载完成')
    logger.info(f'总技能数: {total}')
    logger.info(f'成功: {success_count}  跳过/失败: {fail_count}')
    logger.info(f'总耗时: {elapsed:.1f}s')
    logger.info('=' * 60)


if __name__ == '__main__':
    main()
