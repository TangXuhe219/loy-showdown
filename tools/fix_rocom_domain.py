# -*- coding: utf-8 -*-
"""rocom → nrc 旧域链接修正器（可 dry-run / 可网络校验 / 可备份回滚）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
nrc（https://wiki.biligame.com/nrc/）是同一游戏的重构站，为当前主力数据源；
旧站 rocom 已过期。历史数据（dev 库 `.dev_data/loy_showdown.sqlite`）中
`pet_form_manual_overrides.bwiki_link` 残留 581 条 rocom 域链接，经
[export_db_to_packet_v37.py] 导出为 pets.json 的 bwiki_link（用户可见），
需统一到 nrc 域。本脚本即该修正的执行器。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
修正范围（实测定界，2026-09-13）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. **修正**：`https://wiki.biligame.com/rocom/` → `https://wiki.biligame.com/nrc/`
   - 目标行 = 全库所有 TEXT 列中含该前缀的单元格（当前仅 overrides.bwiki_link）。
   - 页面 slug 不变（nrc 与 rocom 的页面命名空间一致），仅换域名。
2. **不修正**：`https://patchwiki.biligame.com/images/rocom/...`（图片资源域）
   - 实测：同一文件名在 nrc 仓库下 **404**（图片仓库按 wiki 隔离），
     改写只会把「可用的 rocom 图片」变成「404 死链」。
   - 该前缀当前存在于 `skills.icon_url`(dev 80 条) / `pet_forms.icon_url`(seed_rust 12 条)。
   - 另：Web 端已注释「2026-08-24 弃用 Bwiki iconUrl」，技能图标走本地资源，
     故这些字段无需指向 nrc。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 写库前自动备份（`<db>.bak_YYYYmmdd_HHMMSS.<ext>`）
- 单一事务（BEGIN / COMMIT，异常 ROLLBACK）
- 幂等：可重复执行（已 nrc 的行不再命中）
- **网络校验**（默认开启）：逐条 HEAD 校验目标 nrc URL；
  非 200 的行**不改写**并列入报告（避免制造 404 死链，符合 L1-019 不留静默近似债）
- `--no-verify` 可跳过网络校验（离线场景；此时按纯域名替换处理）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    python tools/fix_rocom_domain.py --dry-run          # 只打印，不写库
    python tools/fix_rocom_domain.py                    # 校验后写库
    python tools/fix_rocom_domain.py --db <path>        # 指定库
    python tools/fix_rocom_domain.py --no-verify        # 跳过网络校验
"""
from __future__ import annotations

import argparse
import shutil
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from urllib.parse import quote, unquote

try:
    import requests
except ImportError:
    print('需要 requests 库: pip install requests', file=sys.stderr)
    sys.exit(1)

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'

OLD_WIKI_PREFIX = 'https://wiki.biligame.com/rocom/'
NEW_WIKI_PREFIX = 'https://wiki.biligame.com/nrc/'
# 图片资源域：实测 nrc 仓库无同名文件（404），**禁止**改写
IMAGE_PREFIX = 'https://patchwiki.biligame.com/images/rocom/'

# 已知 slug 差异：rocom 页面名与 nrc 不一致，直接换域名会 404。
# 实测 2026-09-13：映射到 nrc 等价页面（200）后再改写。
#   遁地鼠：rocom「储水期的样子」→ nrc「储水时的样子」
SLUG_ALIASES = {
    '遁地鼠（储水期的样子）': '遁地鼠（储水时的样子）',
}

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': 'https://wiki.biligame.com/nrc/',
}
VERIFY_WORKERS = 4      # 并发校验线程数（过高易触发 567 防盗链）
VERIFY_DELAY = 0.2      # 每请求后的小延时（秒），降低限流风险


def list_tables(conn: sqlite3.Connection) -> list[str]:
    """返回用户表名（排除 sqlite_ 内部表）。"""
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' "
        "AND name NOT LIKE 'sqlite_%'").fetchall()
    return [r[0] for r in rows]


def table_columns(conn: sqlite3.Connection, table: str) -> list[tuple[str, str]]:
    """返回表的 (列名, 列类型) 列表。"""
    return [(r[1], (r[2] or '').upper())
            for r in conn.execute(f'PRAGMA table_info("{table}")').fetchall()]


def collect_updates(conn: sqlite3.Connection) -> list[dict]:
    """全库扫描所有 TEXT 列，收集含 rocom wiki 前缀的待改写单元格。

    仅命中 `wiki.biligame.com/rocom/`（页面链接）；图片资源域不在命中范围。
    定位用隐式主键 rowid（通用，无需各表主键约定）。

    Returns:
        [{table, col, rowid, old, new, label}, ...]
    """
    updates: list[dict] = []
    for table in list_tables(conn):
        for col, coltype in table_columns(conn, table):
            # 只扫文本列（TEXT / 空类型 / VARCHAR 等），跳过数值/布尔列
            if coltype and not any(k in coltype for k in ('CHAR', 'TEXT', 'CLOB')):
                continue
            try:
                rows = conn.execute(
                    f'SELECT rowid, "{col}" FROM "{table}" '
                    f'WHERE "{col}" LIKE ?', (f'%{OLD_WIKI_PREFIX}%',)).fetchall()
            except sqlite3.Error:
                continue  # WITHOUT ROWID 表或无 rowid，跳过
            for rowid, val in rows:
                if not isinstance(val, str):
                    continue
                new = val.replace(OLD_WIKI_PREFIX, NEW_WIKI_PREFIX)
                # 应用已知 slug 别名（rocom 与 nrc 页面名不一致的情形）
                if new.startswith(NEW_WIKI_PREFIX):
                    slug = unquote(new[len(NEW_WIKI_PREFIX):])
                    if slug in SLUG_ALIASES:
                        new = NEW_WIKI_PREFIX + quote(SLUG_ALIASES[slug])
                updates.append({
                    'table': table,
                    'col': col,
                    'rowid': rowid,
                    'old': val,
                    'new': new,
                    'label': f'{table}.{col}#rowid={rowid}',
                })
    return updates


def verify_urls(urls: list[str]) -> dict[str, int | str]:
    """并发 HEAD 校验目标 URL，返回 {url: status_code 或 'EXC'}。"""
    session = requests.Session()
    session.headers.update(HEADERS)
    result: dict[str, int | str] = {}

    def _check(u: str) -> tuple[str, int | str]:
        time.sleep(VERIFY_DELAY)
        for attempt in (1, 2):
            try:
                r = session.head(u, timeout=25, allow_redirects=True)
                if r.status_code in (429, 567) and attempt == 1:
                    time.sleep(3.0)      # 限流/防盗链：短暂等待后重试一次
                    continue
                return u, r.status_code
            except requests.RequestException:
                if attempt == 1:
                    time.sleep(2.0)
                    continue
                return u, 'EXC'
        return u, 'EXC'

    with ThreadPoolExecutor(max_workers=VERIFY_WORKERS) as pool:
        futures = [pool.submit(_check, u) for u in urls]
        done = 0
        for fut in as_completed(futures):
            u, code = fut.result()
            result[u] = code
            done += 1
            if done % 50 == 0:
                print(f'   ... 已校验 {done}/{len(urls)}')
    return result


def report_image_prefix(conn: sqlite3.Connection) -> None:
    """只读报告：图片资源域 rocom 链接分布（本轮不改写，仅提示）。"""
    hits = []
    for table in list_tables(conn):
        for col, coltype in table_columns(conn, table):
            if coltype and not any(k in coltype for k in ('CHAR', 'TEXT', 'CLOB')):
                continue
            try:
                cnt = conn.execute(
                    f'SELECT COUNT(*) FROM "{table}" WHERE "{col}" LIKE ?',
                    (f'%{IMAGE_PREFIX}%',)).fetchone()[0]
            except sqlite3.Error:
                continue
            if cnt:
                hits.append(f'{table}.{col} = {cnt}')
    if hits:
        print('[INFO] 图片资源域 patchwiki/images/rocom 残留（本轮不改写，'
              '实测 nrc 仓库同名文件 404）:')
        for h in hits:
            print(f'   {h}')


def main() -> None:
    parser = argparse.ArgumentParser(
        description='rocom → nrc 旧域链接修正（page 链接改写；图片域不改）')
    parser.add_argument('--db', default=str(DEFAULT_DB), help='目标 sqlite 库路径')
    parser.add_argument('--dry-run', action='store_true',
                        help='只打印将更新的行，不写库')
    parser.add_argument('--no-verify', action='store_true',
                        help='跳过网络 HEAD 校验（离线；按纯域名替换处理）')
    args = parser.parse_args()

    db_path = Path(args.db).resolve()
    if not db_path.exists():
        print(f'[ERR] 库不存在: {db_path}', file=sys.stderr)
        sys.exit(1)
    print(f'[INFO] 目标库: {db_path}')

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        report_image_prefix(conn)
        updates = collect_updates(conn)
        print(f'[STAT] 待改写（wiki 域 rocom → nrc）: {len(updates)} 条')
        if not updates:
            print('[OK] 无待改写行，退出')
            return

        # 目标 URL 唯一化（581 行 → 581 唯一，但保留通用性）
        uniq_new = sorted({u['new'] for u in updates})
        print(f'[STAT] 唯一目标 URL: {len(uniq_new)} 条')

        # 网络校验：只改写 200 的行
        ok_urls: set[str] = set()
        bad: dict[str, int | str] = {}
        if args.no_verify:
            print('[INFO] --no-verify：跳过网络校验，全部按域名替换处理')
            ok_urls = set(uniq_new)
        else:
            print(f'[INFO] 开始 HEAD 校验（{VERIFY_WORKERS} 并发）...')
            t0 = time.time()
            res = verify_urls(uniq_new)
            for u, code in res.items():
                if code == 200:
                    ok_urls.add(u)
                else:
                    bad[u] = code
            print(f'[VERIFY] 校验完成: 200={len(ok_urls)} 非200={len(bad)} '
                  f'用时 {time.time() - t0:.1f}s')

        writable = [u for u in updates if u['new'] in ok_urls]
        skipped = [u for u in updates if u['new'] not in ok_urls]

        if args.dry_run:
            print(f'\n[DRY-RUN] 不写库。将改写 {len(writable)} 条，跳过 {len(skipped)} 条')
            for u in writable[:40]:
                print(f'   {u["label"]}\n      - {u["old"]}\n      + {u["new"]}')
            if len(writable) > 40:
                print(f'   ...（其余 {len(writable) - 40} 条略）')
            if skipped:
                print('\n[DRY-RUN] 未通过校验（保持原值，作为债务报告）:')
                for u in skipped:
                    print(f'   {u["label"]} -> {u["new"]}  '
                          f'[{bad.get(u["new"], "n/a")}]')
            return

        if not writable:
            print('[WARN] 无通过校验的行，未写库')
            return

        # 备份 + 单事务写库
        ts = datetime.now().strftime('%Y%m%d_%H%M%S')
        bak = db_path.with_name(f'{db_path.stem}.bak_{ts}{db_path.suffix}')
        shutil.copy2(db_path, bak)
        print(f'[INFO] 已备份 DB -> {bak.name}')

        try:
            conn.execute('BEGIN')
            affected = 0
            for u in writable:
                cur = conn.execute(
                    f'UPDATE "{u["table"]}" SET "{u["col"]}" = ? '
                    f'WHERE rowid = ?', (u['new'], u['rowid']))
                affected += cur.rowcount
            conn.commit()
        except sqlite3.Error as e:
            conn.execute('ROLLBACK')
            print(f'[ERR] 写库失败已回滚: {e}', file=sys.stderr)
            raise
        print(f'[OK] 已更新 {affected} 行')

        # 回读校验
        left = len(collect_updates(conn))
        print(f'[VERIFY] 剩余 rocom wiki 链接: {left} 条'
              f'（{"全部收敛" if left == 0 else "仍有残留，见跳过清单"}）')
        if skipped:
            print(f'[WARN] 未通过校验保持原值 {len(skipped)} 条:')
            for u in skipped:
                print(f'   {u["label"]} [{bad.get(u["new"], "n/a")}] {u["old"]}')
    finally:
        conn.close()


if __name__ == '__main__':
    main()
