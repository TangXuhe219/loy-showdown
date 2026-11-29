"""
数据库更新脚本：从 Bwiki（rocom）抓取精灵页面链接，更新 pet_forms.bwiki_link 字段。

设计原则：
- **只更新 bwiki_link 字段**，严格保留 pokedex_no / pet_name / form_name 等所有其他字段
  （UPDATE 语句仅设置 bwiki_link 列，不触碰其他列）
- **不处理** sprite_url / shiny_sprite_url / icon_url 字段（相关逻辑已移除）
- 完善的错误处理：网络请求带重试，单页失败不中断整体流程
- 事务管理：所有更新在单一事务中执行，出错整体回滚，保证数据一致性
- 详细日志：同时输出到控制台和 tools/bwiki_update.log，记录每一步进度与失败原因

匹配规则（参考精灵图鉴页链接命名）：
- default 形态：页面名 == pet_name（如"迪莫"）
- variant 形态：
    - form_name == "本来的样子"：页面名 == pet_name（默认页面）
    - 否则：先试 "pet_name（form_name）"，再退回 pet_name
- leader 形态：先试 "pet_name（form_name）"（首领化名+形态），
    再试 "pet_name（首领形态）"，最后退回 pet_name

匹配不到的保持 bwiki_link 为 NULL，并输出列表供手动补全。

用法：
    python tools/update_bwiki_links.py [--db DB_PATH] [--retry N] [--timeout S] [--dry-run]
"""
import argparse
import logging
import os
import random
import re
import sqlite3
import sys
import time
from datetime import datetime
from urllib.parse import unquote, quote

try:
    import requests
except ImportError:
    print('需要 requests 库: pip install requests', file=sys.stderr)
    sys.exit(1)


# ── 常量配置 ──────────────────────────────────────────────────

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

BASE = 'https://wiki.biligame.com/rocom/'
HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': 'https://wiki.biligame.com/rocom/',
}

# 持久化 Session（复用 TCP 连接和 Cookie，降低被限流风险）
_session: 'requests.Session | None' = None


def get_session() -> 'requests.Session':
    """获取全局 requests.Session，惰性初始化并复用 HEADERS。"""
    global _session
    if _session is None:
        _session = requests.Session()
        _session.headers.update(HEADERS)
    return _session

# 抓取这些页面，合并其中的精灵链接。
# 精灵图鉴：主形态/地区形态/首领形态 都有独立页面链接。
# 精灵筛选：表格行，每行精灵名是链接。
PAGES = [
    '精灵图鉴',
    '精灵筛选',
]

# 排除的导航类页面名（非精灵页面）。
EXCLUDE_NAMES = {
    '首页', '技能图鉴', '精灵图鉴', '精灵筛选', '最近更改', '随机页面',
    '帮助', '社区主页', '关于我们', '免责声明', '隐私政策', '上传文件',
    '特殊:特殊页面', '特殊:最近更改', '特殊:随机', '特殊:上传文件',
    '分类:精灵', '分类:技能', '特殊:搜索',
}

# 非精灵页面的命名空间前缀。
EXCLUDE_PREFIXES = (
    '文件:', '特殊:', '分类:', 'MediaWiki:', '模板:', '帮助:',
    'Help:', 'Module:',
)

# 需要跳过的文件扩展名（链接指向图片/脚本等资源）。
EXCLUDE_EXTENSIONS = frozenset((
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'css', 'js',
))

# 日志文件路径。
LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'bwiki_update.log'
)

# 未匹配列表输出路径。
UNMATCHED_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'bwiki_unmatched.txt'
)


# ── 日志配置 ──────────────────────────────────────────────────

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：同时输出到控制台和文件。"""
    logger = logging.getLogger('bwiki_update')
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()

    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S'
    )

    # 控制台 handler
    sh = logging.StreamHandler(sys.stdout)
    sh.setLevel(logging.DEBUG if verbose else logging.INFO)
    sh.setFormatter(fmt)
    logger.addHandler(sh)

    # 文件 handler（追加模式，记录完整历史）
    try:
        fh = logging.FileHandler(LOG_PATH, encoding='utf-8')
        fh.setLevel(logging.DEBUG)
        fh.setFormatter(fmt)
        logger.addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {LOG_PATH}: {e}，仅输出到控制台')

    return logger


# ── 网络抓取（带重试）────────────────────────────────────────

def fetch_page(name: str, logger: logging.Logger,
               retry: int = 3, timeout: int = 30):
    """抓取单个 Bwiki 页面 HTML，失败时重试。

    使用持久化 Session 复用连接，按状态码区分重试策略：
    - 404（页面不存在）：立即跳过，返回 None（重试无意义）
    - 429（限流）：等待 60s + 抖动后重试
    - 567（防盗链）/ 5xx（服务器错误）：指数退避 2s/4s/8s + 随机抖动重试
    - 其他网络异常：指数退避重试

    Args:
        name: 页面名（中文）。
        logger: 日志记录器。
        retry: 最大重试次数（含首次）。
        timeout: 单次请求超时秒数。

    Returns:
        页面 HTML 文本；404 时返回 None 表示页面不存在。
    """
    url = BASE + quote(name)
    session = get_session()
    last_err: Exception | None = None
    for attempt in range(1, retry + 1):
        try:
            logger.debug(f'  请求 [{attempt}/{retry}] {name} -> {url}')
            r = session.get(url, timeout=timeout)
            r.raise_for_status()
            r.encoding = 'utf-8'
            return r.text
        except requests.HTTPError as e:
            last_err = e
            status = e.response.status_code if e.response is not None else None
            # 404 页面不存在，重试无意义，直接跳过
            if status == 404:
                logger.debug(f'  页面不存在 (404)，跳过: {name}')
                return None
            # 429 限流，等待较长时间后重试
            if status == 429:
                wait = 60 + random.uniform(0, 10)
                logger.debug(f'  被限流 (429)，{wait:.1f}s 后重试...')
                time.sleep(wait)
                continue
            # 567 防盗链 / 5xx 服务器错误：指数退避 + 抖动
            logger.debug(f'  请求失败 [{attempt}/{retry}] HTTP {status}: {e}')
            if attempt < retry:
                wait = 2 ** attempt  # 指数退避：2s, 4s, 8s...
                jitter = random.uniform(0, 1)  # 0-1s 随机抖动
                logger.debug(f'  {wait}s + {jitter:.1f}s 抖动后重试...')
                time.sleep(wait + jitter)
        except requests.RequestException as e:
            # 其他网络错误（连接超时、DNS 失败等）：指数退避重试
            last_err = e
            logger.debug(f'  请求失败 [{attempt}/{retry}]: {e}')
            if attempt < retry:
                wait = 2 ** attempt
                jitter = random.uniform(0, 1)
                time.sleep(wait + jitter)
    raise requests.RequestException(
        f'抓取 {name} 失败（重试 {retry} 次）: {last_err}'
    )


def extract_pet_links(html: str, logger: logging.Logger) -> dict:
    """从 HTML 中提取 /rocom/xxx 形式的精灵页面链接。

    Returns:
        {页面名(解码中文): 完整URL}。
    """
    links = {}
    pattern = re.compile(
        r'href="(?:https?://wiki\.biligame\.com)?//?rocom/([^"#?]+)"'
    )
    for m in pattern.finditer(html):
        encoded = m.group(1)
        page_name = unquote(encoded)

        # 跳过非页面（文件、特殊页、命名空间前缀等）
        if page_name.startswith(EXCLUDE_PREFIXES):
            continue
        if '.' in page_name:
            ext = page_name.split('.')[-1].lower()
            if ext in EXCLUDE_EXTENSIONS:
                continue
        if page_name in EXCLUDE_NAMES:
            continue

        full_url = BASE + quote(page_name, safe='（）·-—')
        links[page_name] = full_url
    logger.debug(f'  正则提取到 {len(links)} 个候选链接')
    return links


# ── 罗马数字归一化 ────────────────────────────────────────────

# Unicode 罗马数字 → ASCII 映射（Ⅰ-Ⅻ 及小写 ⅰ-ⅻ）
_ROMAN_MAP = {
    'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V',
    'Ⅵ': 'VI', 'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X',
    'Ⅺ': 'XI', 'Ⅻ': 'XII',
    'ⅰ': 'i', 'ⅱ': 'ii', 'ⅲ': 'iii', 'ⅳ': 'iv', 'ⅴ': 'v',
    'ⅵ': 'vi', 'ⅶ': 'vii', 'ⅷ': 'viii', 'ⅸ': 'ix', 'ⅹ': 'x',
    'ⅺ': 'xi', 'ⅻ': 'xii',
}


def normalize_roman(name: str) -> str:
    """将 Unicode 罗马数字（Ⅰ-Ⅻ）归一化为 ASCII（I-XII）。

    数据库 pet_name 可能存储 Unicode 罗马数字（如'洛克王国Ⅹ'），
    而 Bwiki 页面名使用 ASCII 罗马数字（如'洛克王国X'），
    匹配前需统一格式，否则候选页面名无法命中。
    """
    result = name
    for roman, ascii_val in _ROMAN_MAP.items():
        result = result.replace(roman, ascii_val)
    return result


# ── 匹配逻辑 ──────────────────────────────────────────────────

def candidates_for(form_type: str, pet_name: str, form_name) -> list:
    """根据形态类型生成候选页面名（按优先级排序）。

    严格使用数据库中已有的 pet_name / form_name 进行拼接，不修改原值。
    拼接前对 pet_name / form_name 做罗马数字归一化，确保与 Bwiki 页面名格式一致。
    """
    # 罗马数字归一化：数据库可能存 Unicode Ⅰ-Ⅻ，Bwiki 用 ASCII I-XII
    pet_name = normalize_roman(pet_name)
    if form_name:
        form_name = normalize_roman(form_name)

    if form_type == 'leader':
        # 首领形态：Bwiki 上可能按 form_name 细分页面
        # （如"鸭吉吉国王（蓬松的样子）"），也有"（首领形态）"汇总页。
        if form_name and form_name != '本来的样子':
            return [
                f'{pet_name}（{form_name}）',
                f'{pet_name}（首领形态）',
                pet_name,
            ]
        # form_name 为空或"本来的样子" → 默认首领页面
        return [pet_name, f'{pet_name}（首领形态）']
    if form_type == 'variant':
        if form_name and form_name != '本来的样子':
            return [f'{pet_name}（{form_name}）', pet_name]
        # 本来的样子 → 默认页面
        return [pet_name]
    # default
    return [pet_name]


def match_link(form_type: str, pet_name: str, form_name,
               all_links: dict, logger: logging.Logger):
    """为单条形态记录匹配 Bwiki 链接。

    Returns:
        (matched_url, matched_page_name, tried_candidates)
        - 匹配成功：matched_url 非 None
        - 匹配失败：matched_url 为 None，tried_candidates 记录尝试过的候选
    """
    cands = candidates_for(form_type, pet_name, form_name)
    for cand in cands:
        if cand in all_links:
            return all_links[cand], cand, cands
    return None, None, cands


# ── 数据库更新（事务）─────────────────────────────────────────

def update_database(db_path: str, all_links: dict, logger: logging.Logger,
                    dry_run: bool = False) -> tuple:
    """读取 pet_forms 表，匹配 bwiki_link 并更新。

    **安全保证**：
    - 仅执行 `UPDATE pet_forms SET bwiki_link=? WHERE id=?`
    - 不修改 pokedex_no / pet_name / form_name 等任何其他字段
    - 所有更新在单一事务中执行；任意异常触发 ROLLBACK，数据回到更新前状态

    Returns:
        (total, matched, unmatched_list)
        unmatched_list 元素: (pokedex_no, form_type, pet_name, form_name, first_candidate)
    """
    conn = sqlite3.connect(db_path)
    conn.isolation_level = None  # 手动事务模式
    cur = conn.cursor()

    total = 0
    matched = 0
    unmatched = []

    try:
        # 开启显式事务
        cur.execute('BEGIN')
        logger.info('已开启数据库事务')

        # 读取所有形态（只读，不修改）
        rows = cur.execute(
            'SELECT id, pokedex_no, form_type, pet_name, form_name '
            'FROM pet_forms ORDER BY pokedex_no, form_type, pet_name'
        ).fetchall()
        total = len(rows)
        logger.info(f'读取 pet_forms 记录: {total} 条')

        # 逐条匹配并更新 bwiki_link
        for fid, pno, ftype, pname, fname in rows:
            url, matched_name, cands = match_link(
                ftype, pname, fname, all_links, logger
            )
            if url:
                # ★ 只更新 bwiki_link 列，其他列保持不变
                cur.execute(
                    'UPDATE pet_forms SET bwiki_link=? WHERE id=?',
                    (url, fid)
                )
                matched += 1
                logger.debug(
                    f'  匹配 NO.{pno} {ftype} {pname}/{fname or "默认"} '
                    f'-> {matched_name}'
                )
            else:
                # 未匹配：显式置 NULL（清除可能的旧值）
                cur.execute(
                    'UPDATE pet_forms SET bwiki_link=NULL WHERE id=?',
                    (fid,)
                )
                unmatched.append((pno, ftype, pname, fname, cands[0]))
                logger.debug(
                    f'  未匹配 NO.{pno} {ftype} {pname}/{fname or "默认"} '
                    f'(候选: {cands[0]})'
                )

        if dry_run:
            # 试运行：回滚所有更改
            cur.execute('ROLLBACK')
            logger.info('DRY-RUN 模式：已回滚所有更新，数据库未变更')
        else:
            cur.execute('COMMIT')
            logger.info('已提交事务，更新生效')

    except Exception as e:
        # 任何异常：回滚保证数据一致
        try:
            cur.execute('ROLLBACK')
            logger.error(f'发生异常，已回滚事务: {e}')
        except sqlite3.Error as rollback_err:
            logger.error(f'回滚失败: {rollback_err}')
        raise
    finally:
        conn.close()

    return total, matched, unmatched


# ── 未匹配列表输出 ────────────────────────────────────────────

def write_unmatched(unmatched: list, logger: logging.Logger) -> None:
    """将未匹配列表写入文件，方便手动补全。"""
    try:
        with open(UNMATCHED_PATH, 'w', encoding='utf-8') as f:
            f.write('图鉴号\t形态类型\t精灵名\tform_name\t首选候选页面名\n')
            for pno, ftype, pname, fname, cand in unmatched:
                f.write(f'{pno}\t{ftype}\t{pname}\t{fname or ""}\t{cand}\n')
        logger.info(f'未匹配列表已写入: {UNMATCHED_PATH}')
    except OSError as e:
        logger.warning(f'写入未匹配列表失败: {e}')


# ── 主函数 ────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description='从 Bwiki 抓取链接，更新 pet_forms.bwiki_link 字段'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 文件路径')
    parser.add_argument('--retry', type=int, default=3,
                        help='网络请求重试次数（默认 3）')
    parser.add_argument('--timeout', type=int, default=30,
                        help='网络请求超时秒数（默认 30）')
    parser.add_argument('--dry-run', action='store_true',
                        help='试运行：仅匹配不写入数据库')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='输出 DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(verbose=args.verbose)
    logger.info('============================================================')
    logger.info(f'Bwiki 链接更新任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'重试次数: {args.retry}, 超时: {args.timeout}s, '
                f'dry-run: {args.dry_run}')

    # 1. 校验数据库文件
    if not os.path.exists(args.db):
        logger.error(f'数据库文件不存在: {args.db}')
        sys.exit(1)
    logger.info('数据库文件检查通过')

    # 1.1 数据库备份（抓取失败时可用 restore_db.py 回滚）
    try:
        from backup_db import backup_db
        backup_db(args.db, logger)
    except Exception as e:
        logger.warning(f'数据库备份失败（不阻断抓取）: {e}')

    # 2. 抓取 Bwiki 页面，合并链接
    logger.info('-' * 40)
    logger.info('阶段 1：抓取 Bwiki 页面')
    all_links = {}
    for page in PAGES:
        logger.info(f'抓取页面: {page}')
        try:
            html = fetch_page(page, logger,
                              retry=args.retry, timeout=args.timeout)
            # 404 时 fetch_page 返回 None，跳过该页面
            if html is None:
                logger.warning(f'  页面不存在 (404)，跳过: {page}')
                continue
            links = extract_pet_links(html, logger)
            logger.info(f'  获取 {len(links)} 个链接')
            all_links.update(links)
        except Exception as e:
            logger.error(f'  抓取失败，跳过该页面: {e}')
            # 单页失败不中断整体流程，继续抓下一页
    logger.info(f'合计不同页面名: {len(all_links)}')

    if not all_links:
        logger.error('未获取到任何 Bwiki 链接，终止更新')
        sys.exit(1)

    # 3. 匹配并更新数据库
    logger.info('-' * 40)
    logger.info('阶段 2：匹配并更新 bwiki_link 字段')
    try:
        total, matched, unmatched = update_database(
            args.db, all_links, logger, dry_run=args.dry_run
        )
    except Exception as e:
        logger.error(f'数据库更新失败，任务终止: {e}')
        sys.exit(1)

    # 4. 输出统计
    logger.info('-' * 40)
    logger.info('阶段 3：统计与报告')
    logger.info(f'总形态记录: {total}')
    logger.info(f'匹配成功: {matched} ({matched * 100 // total if total else 0}%)')
    logger.info(f'未匹配: {len(unmatched)}')

    if unmatched:
        logger.info('未匹配列表（bwiki_link 置 NULL，待手动补全）:')
        logger.info(f'  {"图鉴号":<8}{"形态类型":<10}{"精灵名":<18}'
                    f'{"form_name":<22}首选候选')
        for pno, ftype, pname, fname, cand in unmatched:
            logger.info(f'  {pno:<8}{ftype:<10}{pname:<18}'
                        f'{fname or "":<22}{cand}')
        write_unmatched(unmatched, logger)

    logger.info('============================================================')
    logger.info('任务完成')
    sys.exit(0)


if __name__ == '__main__':
    main()