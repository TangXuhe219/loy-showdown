# -*- coding: utf-8 -*-
"""图鉴数据三源对账（2026-10-14，版本调整管理数据包同步机制配套）。

背景：版本调整公告解析的「匹配」依赖 battle-server 权威库 pet_forms；客户端图鉴
走 seed.db（assets/seed_data/seed.db，R2 分发）。两源无自动同步——seed 更新
（图鉴扩容批）后服务端权威库可能滞后，表现为公告里新精灵永远「未匹配」。

三源：
  1. seed.db            客户端分发真相源（assets/seed_data/seed.db）
  2. dev 权威库          本地开发库（.dev_data/loy_showdown.sqlite）
  3. 生产 PG（可选）     --prod-dsn 或环境变量 LOY_PROD_PG_DSN（psycopg 未装则跳过）

输出：各源 pet_forms 行数 + max(pokedex_no) + 两两名字差集（谁有谁没有）。
退出码：全部一致 0；存在差集 1（CI/部署预检可用）。

用法：
  python tools/dex_sync_status.py
  python tools/dex_sync_status.py --prod-dsn postgresql://user:pass@host/db
"""

import argparse
import os
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEED_DB = ROOT / 'assets' / 'seed_data' / 'seed.db'
DEV_DB = ROOT / '.dev_data' / 'loy_showdown.sqlite'


def load_sqlite_names(path: Path) -> dict:
    """(行数, max_dex, set(pet_name))；库不存在返回 None。"""
    if not path.exists():
        return None
    db = sqlite3.connect(str(path))
    try:
        rows = db.execute(
            'SELECT pet_name, pokedex_no FROM pet_forms'
        ).fetchall()
    finally:
        db.close()
    names = [r[0] for r in rows]
    max_dex = max((r[1] for r in rows if r[1] is not None), default=0)
    return {'count': len(rows), 'max_dex': max_dex, 'names': set(names)}


def load_pg_names(dsn: str) -> dict:
    try:
        import psycopg  # 可选依赖；未安装则跳过生产对账
    except ImportError:
        print('[跳过] 生产 PG：未安装 psycopg（pip install \"psycopg[binary]\"）')
        return None
    import psycopg
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute('SELECT pet_name, pokedex_no FROM pet_forms')
            rows = cur.fetchall()
    names = [r[0] for r in rows]
    max_dex = max((r[1] for r in rows if r[1] is not None), default=0)
    return {'count': len(rows), 'max_dex': max_dex, 'names': set(names)}


def diff_report(label_a: str, a: dict, label_b: str, b: dict) -> list[str]:
    problems = []
    only_a = sorted(a['names'] - b['names'])
    only_b = sorted(b['names'] - a['names'])
    if only_a:
        problems.append(f'  {label_a} 有 / {label_b} 无（{len(only_a)}）: {only_a[:20]}')
    if only_b:
        problems.append(f'  {label_b} 有 / {label_a} 无（{len(only_b)}）: {only_b[:20]}')
    if a['count'] != b['count']:
        problems.append(f'  行数不一致: {label_a}={a["count"]} vs {label_b}={b["count"]}')
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--prod-dsn', default=os.environ.get('LOY_PROD_PG_DSN', ''),
                        help='生产 PG DSN（缺省读 LOY_PROD_PG_DSN；空=跳过生产对账）')
    args = parser.parse_args()

    sources: list[tuple[str, dict]] = []
    seed = load_sqlite_names(SEED_DB)
    dev = load_sqlite_names(DEV_DB)
    if seed is None:
        print(f'[错误] seed 不存在: {SEED_DB}')
        return 2
    sources.append(('seed.db(客户端真相源)', seed))
    if dev is not None:
        sources.append(('dev权威库', dev))

    prod = None
    if args.prod_dsn.strip():
        prod = load_pg_names(args.prod_dsn.strip())
        if prod is not None:
            sources.append(('生产PG', prod))

    for label, s in sources:
        print(f'{label}: {s["count"]} 行, max(pokedex_no)={s["max_dex"]}, 去重名 {len(s["names"])}')

    problems: list[str] = []
    for i in range(len(sources) - 1):
        a, b = sources[i], sources[i + 1]
        issues = diff_report(a[0], a[1], b[0], b[1])
        if issues:
            problems.append(f'{a[0]} ↔ {b[0]}:')
            problems.extend(issues)

    if problems:
        print('\n=== 差集（seed 更新后服务端未同步的典型表现）===')
        for p in problems:
            print(p)
        print('\n处置：跑图鉴扩容补批把缺口灌回 seed.db → 服务端补导（写入通道走 ADR，')
        print('自动 diff-merge 有吞掉 admin_data 热修的风险，禁止无审计直写）。')
        return 1
    print('\n全部一致 ✓')
    return 0


if __name__ == '__main__':
    sys.exit(main())
