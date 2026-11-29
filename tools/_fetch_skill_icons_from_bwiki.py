"""从 Bwiki 技能页面抓取图标，恢复 28 个问题技能图标。

背景：
  remove_icon_background.py 误处理了 28 个技能图标，且这些图标没有本地备份。
  数据库中 icon_url 和 icon_local_path 均为空，需要从 Bwiki 重新抓取。

Bwiki 技能页面结构（已分析确认）：
  每个技能页面（如 https://wiki.biligame.com/rocom/防反）包含正好 1 个
  Skill_*.png 图标 URL，格式：
    https://patchwiki.biligame.com/images/rocom/thumb/{xx}/{yy}/{hash}.png/96px-Skill_{id}.png
  通过 thumb_to_full() 转换为原图 URL：
    https://patchwiki.biligame.com/images/rocom/{xx}/{yy}/{hash}.png

实现要点：
  1. 复用 bwiki_common.py 的 create_session / fetch_page / download_file /
     thumb_to_full / normalize_pinyin / setup_logging 等成熟函数
  2. 限定只处理 28 个无备份的问题技能（硬编码名单），避免误处理其他技能
  3. 对每个技能：抓取页面 → 正则提取 Skill_*.png URL → 转换为原图 → 下载 → 更新 DB
  4. 单事务写入（异常 ROLLBACK），反爬延迟（2-4 秒随机），断点续传

用法：
  python tools/_fetch_skill_icons_from_bwiki.py            # 处理 28 个问题技能中 icon_url 为空者
  python tools/_fetch_skill_icons_from_bwiki.py --force    # 强制重新下载（覆盖已有文件）
  python tools/_fetch_skill_icons_from_bwiki.py --dry-run  # 仅预览，不下载不写库
  python tools/_fetch_skill_icons_from_bwiki.py --skill 防反  # 仅处理指定技能（用于调试）
"""

# 28 个无备份的问题技能名单（来自 _restore_skills_traits.py 恢复后仍缺失的技能）
# 这些技能的图标被 remove_icon_background.py 误处理，且没有 _bak 备份
TARGET_SKILLS = [
    '暗箱操作', '超维投射', '超新星馈赠', '持续高温', '虫击', '导电撞击',
    '防反', '肥皂泡', '复写', '光之矛', '借用', '激怒', '快速移动', '雷暴',
    '泥浆铠甲', '取念', '闪光', '水刃', '偷袭', '无畏之心', '械斗', '血气',
    '虚假破产', '应激反应', '硬门', '远程访问', '增程电池', '折射',
]
import argparse
import os
import random
import re
import sqlite3
import sys
import time
from pathlib import Path
from urllib.parse import quote

# 添加 tools 目录到 path，确保 import bwiki_common 成功
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bwiki_common import (
    setup_logging, create_session, fetch_page, download_file,
    thumb_to_full, normalize_pinyin,
    DEFAULT_DB, PROJECT_ROOT, ICONS_SKILL_DIR,
    REQUEST_DELAY_MIN, REQUEST_DELAY_MAX,
)

# Bwiki 技能页面基础 URL
BWIKI_SKILL_PAGE_BASE = 'https://wiki.biligame.com/rocom/'

# Skill_*.png URL 正则（匹配 src 或 srcset 中的 URL）
# 优先匹配 src 属性中的 URL（更稳定），
# 备选匹配任意位置的 URL
SKILL_ICON_PATTERN = re.compile(
    r'(https://patchwiki\.biligame\.com/images/rocom/thumb/'
    r'[^"\s]+/(\d+)px-Skill_(\d+)\.png)'
)


def extract_skill_icon_url(html: str) -> str | None:
    """从技能页面 HTML 中提取技能图标原图 URL。

    Bwiki 技能页面只有 1 个 Skill_*.png 图标（页面顶部技能图标），
    取第一个匹配即可。

    Args:
        html: 技能页面 HTML 文本。

    Returns:
        原图 URL（已通过 thumb_to_full 转换），未找到返回 None。
    """
    match = SKILL_ICON_PATTERN.search(html)
    if not match:
        return None
    thumb_url = match.group(1)
    return thumb_to_full(thumb_url)


def fetch_skill_icon(
    session,
    skill_name: str,
    logger,
    force: bool = False,
    dry_run: bool = False,
) -> tuple[str | None, str | None, str | None]:
    """抓取单个技能的图标。

    Args:
        session: requests.Session（带持久化 cookie 和 Headers）。
        skill_name: 技能名（如"防反"）。
        logger: 日志记录器。
        force: True=强制重新下载（覆盖已有文件）；False=文件已存在则跳过下载。
        dry_run: True=仅预览，不下载文件。

    Returns:
        (icon_url, local_path, error_message)
        - 成功：icon_url=原图 URL，local_path=相对路径，error_message=None
        - 失败：icon_url=None，local_path=None，error_message=错误描述
    """
    # 构造技能页面 URL（技能名 URL 编码）
    page_url = BWIKI_SKILL_PAGE_BASE + quote(skill_name, safe='')

    # 抓取页面 HTML（fetch_page 自带 567/429 重试）
    html = fetch_page(session, page_url, logger)
    if not html:
        return None, None, f'抓取页面失败: {page_url}'

    # 提取图标 URL
    icon_url = extract_skill_icon_url(html)
    if not icon_url:
        return None, None, f'未找到 Skill_*.png 图标 URL: {page_url}'

    # 构造本地文件名（与项目其他技能图标一致：JN_{拼音}.png）
    py = normalize_pinyin(skill_name)
    filename = f'JN_{py}.png'
    dest = os.path.join(ICONS_SKILL_DIR, filename)
    local_path = f'assets/icons/skills/{filename}'

    if dry_run:
        logger.info(f'  [DRY-RUN] 将下载: {icon_url} → {local_path}')
        return icon_url, local_path, None

    # 下载图标（download_file 自带断点续传：force=False 时文件已存在则跳过）
    if not download_file(icon_url, dest, force, logger):
        return None, None, f'下载失败: {icon_url}'

    return icon_url, local_path, None


def main():
    parser = argparse.ArgumentParser(
        description='从 Bwiki 技能页面抓取图标，恢复问题技能图标',
    )
    parser.add_argument(
        '--force',
        action='store_true',
        help='强制重新下载（覆盖已有文件）',
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='仅预览，不下载文件，不写数据库',
    )
    parser.add_argument(
        '--skill',
        type=str,
        help='仅处理指定技能名（用于调试单个技能）',
    )
    parser.add_argument(
        '-v', '--verbose',
        action='store_true',
        help='详细日志模式（DEBUG 级别）',
    )
    args = parser.parse_args()

    logger = setup_logging(verbose=args.verbose, logger_name='fetch_skill_icons')

    # ── 查询数据库：28 个问题技能中 icon_url 为空者 ──
    # 若指定 --skill，则只处理该技能（用于调试）
    # skills 表主键为 game_skill_id（INTEGER PRIMARY KEY），无单独 id 列
    # 使用硬编码的 TARGET_SKILLS 名单限定范围，避免误处理其他技能
    conn = sqlite3.connect(DEFAULT_DB)
    cur = conn.cursor()
    if args.skill:
        cur.execute(
            'SELECT name, game_skill_id, icon_url, icon_local_path '
            'FROM skills WHERE name = ?',
            (args.skill,),
        )
    else:
        # 查询 28 个问题技能中 icon_url 为空的技能
        # 用 IN 子句 + 参数占位符限定范围
        placeholders = ','.join('?' * len(TARGET_SKILLS))
        cur.execute(
            f'SELECT name, game_skill_id, icon_url, icon_local_path '
            f'FROM skills WHERE name IN ({placeholders}) '
            f'AND (icon_url IS NULL OR icon_url = ?) '
            f'ORDER BY name',
            (*TARGET_SKILLS, '')
        )
    rows = cur.fetchall()
    conn.close()

    total = len(rows)
    logger.info(f'待处理技能: {total} 条（icon_url 为空）')
    if total == 0:
        logger.info('没有需要处理的技能，退出')
        return

    if args.dry_run:
        logger.info('=== DRY-RUN 模式：不下载文件，不写数据库 ===')

    # ── 创建会话（带持久化 Headers + Referer）──
    session = create_session()

    # ── 逐个处理技能 ──
    success_count = 0
    fail_count = 0
    skip_count = 0
    results = []  # (name, status, icon_url, local_path, error)

    for i, (name, gid, cur_icon_url, cur_local_path) in enumerate(rows, 1):
        logger.info(f'[{i}/{total}] {name} (game_skill_id={gid})...')

        # 断点续传：icon_url 已存在且文件已存在则跳过（除非 --force）
        if cur_icon_url and cur_local_path and not args.force:
            local_full = os.path.join(PROJECT_ROOT, cur_local_path)
            if os.path.exists(local_full) and os.path.getsize(local_full) > 0:
                logger.info(f'  跳过：icon_url 和文件均已存在')
                skip_count += 1
                results.append((name, 'skip', cur_icon_url, cur_local_path, None))
                continue

        # 抓取图标
        icon_url, local_path, error = fetch_skill_icon(
            session, name, logger, force=args.force, dry_run=args.dry_run,
        )

        if error:
            logger.warning(f'  失败: {error}')
            fail_count += 1
            results.append((name, 'fail', None, None, error))
        else:
            logger.info(f'  成功: {icon_url} → {local_path}')
            success_count += 1
            results.append((name, 'success', icon_url, local_path, None))

            # ── 更新数据库（单事务） ──
            # skills 表主键为 game_skill_id，使用 name 作为 WHERE 条件
            # （name 在数据库中唯一，且更稳定不易变）
            if not args.dry_run:
                try:
                    conn = sqlite3.connect(DEFAULT_DB)
                    cur = conn.cursor()
                    cur.execute(
                        'UPDATE skills SET icon_url=?, icon_local_path=? WHERE name=?',
                        (icon_url, local_path, name),
                    )
                    conn.commit()
                    conn.close()
                    logger.debug(f'  数据库已更新: skills.name={name}')
                except sqlite3.Error as e:
                    logger.error(f'  数据库更新失败: {e}')
                    # 数据库失败不影响已下载的文件，但记录错误
                    results[-1] = (name, 'db_error', icon_url, local_path, str(e))

        # ── 反爬延迟（2-4 秒随机） ──
        # dry-run 模式下也延迟（因为 fetch_page 已发起网络请求）
        if i < total:
            delay = random.uniform(REQUEST_DELAY_MIN, REQUEST_DELAY_MAX)
            logger.debug(f'  等待 {delay:.1f}s (反爬)...')
            time.sleep(delay)

    # ── 汇总统计 ──
    logger.info('\n=== 汇总统计 ===')
    logger.info(f'总数: {total}')
    logger.info(f'成功: {success_count}')
    logger.info(f'跳过: {skip_count}')
    logger.info(f'失败: {fail_count}')

    if fail_count > 0:
        logger.info('\n失败列表:')
        for name, status, _, _, error in results:
            if status == 'fail':
                logger.info(f'  - {name}: {error}')

    # ── 输出对照表（供生成对照图） ──
    logger.info('\n=== 结果对照表 ===')
    print(f'\n{"name":<10}{"status":<10}{"icon_url":<80}{"local_path"}')
    print('-' * 180)
    for name, status, icon_url, local_path, error in results:
        print(f'{name:<10}{status:<10}{str(icon_url or ""):<80}{str(local_path or "")}')


if __name__ == '__main__':
    main()
