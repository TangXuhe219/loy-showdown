#!/usr/bin/env python3
"""
回填种族值（Bwiki HTML 权威覆盖 DB）
=====================================

用途：
  修复种族值六项与 Bwiki 渲染 HTML 不一致的精灵。根因：Bwiki wikitext
  原始模板（?action=raw）中部分精灵的种族值是过时数据（非占位 5 但不正确），
  而 update_bwiki_data.py 的 scrape_pet_page 合并策略是"raw 优先、raw 有值
  就不被 HTML 覆盖"，导致 Bwiki 渲染 HTML 中的最新值被忽略。

  典型案例：叮叮恶魔
    - DB 现值（= raw 模板 = pak 数据提取）：108/140/55/73/54/105（总和 535）
    - Bwiki HTML 渲染（= 用户期望）：  117/125/53/103/73/105（总和 576）
    - 物攻/物防/魔防差异巨大，导致反推计算完全失败

两阶段修复：
  - 阶段1（--phase1，默认）：仅处理"六项全 5"的占位精灵
  - 阶段2（--phase2）：处理所有"Bwiki HTML 与 DB 现值不一致"的精灵，
    以 Bwiki HTML 渲染值为权威覆盖 DB

筛选条件：
  - 阶段1：hp=5 AND attack=5 AND magic_attack=5 AND defense=5
           AND magic_defense=5 AND speed=5
  - 阶段2：全量精灵，逐条对比 Bwiki HTML 解析值与 DB 现值，
           任一字段不一致即纳入回填范围

回填规则：
  - 数据源：tools/cache/bwiki/pages/pets/{pet_name}.html（Bwiki 渲染 HTML 缓存）
  - 解析方式：复用 bwiki_common.parse_basic_info_from_html
  - 覆盖 6 个种族值字段（hp/attack/magic_attack/defense/magic_defense/speed）
  - 同时更新 stat_total 为六项之和（确保一致性）

安全保证：
  - 单事务执行，异常自动 ROLLBACK
  - 不触碰 pokedex_no/pet_name/form_name（身份红线字段）
  - 默认 dry-run，必须显式 --execute 才实际写入
  - 修改前输出每条 diff，并交叉校验 sum(六项) == stat_total

运行：
  python tools/fix_stats_from_bwiki.py                      # 阶段1 dry-run
  python tools/fix_stats_from_bwiki.py --phase2             # 阶段2 dry-run
  python tools/fix_stats_from_bwiki.py --phase2 --execute   # 阶段2 实际回填
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

# 把 tools/ 目录加入 sys.path 以便 import bwiki_common
sys.path.insert(0, str(Path(__file__).resolve().parent))
from bwiki_common import parse_basic_info_from_html  # noqa: E402

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / ".dev_data" / "loy_showdown.sqlite"
BWIKI_HTML_CACHE_DIR = PROJECT_ROOT / "tools" / "cache" / "bwiki" / "pages" / "pets"

# Bwiki 解析返回的中文 key → DB 列名映射
STAT_KEY_MAP = [
    ('生命', 'hp'),
    ('物攻', 'attack'),
    ('魔攻', 'magic_attack'),
    ('物防', 'defense'),
    ('魔防', 'magic_defense'),
    ('速度', 'speed'),
]

# 占位值常量：六项全为此值时视为占位
PLACEHOLDER_VALUE = 5


def find_html_cache(pet_name: str, form_name: str) -> Path | None:
    """定位 Bwiki HTML 缓存文件。"""
    candidates = [BWIKI_HTML_CACHE_DIR / f"{pet_name}.html"]
    if form_name:
        candidates.append(BWIKI_HTML_CACHE_DIR / f"{pet_name}_{form_name}.html")
    for p in candidates:
        if p.exists() and p.stat().st_size > 0:
            return p
    return None


def parse_stats_from_html(html_path: Path) -> dict[str, int] | None:
    """从 Bwiki 渲染 HTML 解析六项种族值，返回 DB 列名 → int 映射。

    解析失败或值异常（任意一项 <= 0）时返回 None。
    """
    html = html_path.read_text(encoding='utf-8', errors='ignore')
    parsed = parse_basic_info_from_html(html)
    result: dict[str, int] = {}
    for cn_key, db_field in STAT_KEY_MAP:
        val = parsed.get(cn_key)
        try:
            ival = int(val) if val is not None else 0
        except (ValueError, TypeError):
            ival = 0
        if ival <= 0:
            return None
        result[db_field] = ival
    return result


def main():
    parser = argparse.ArgumentParser(description='回填种族值（Bwiki HTML 权威覆盖 DB）')
    parser.add_argument('--db', type=Path, default=DB_PATH, help='SQLite DB 路径')
    parser.add_argument('--execute', action='store_true',
                        help='实际执行回填（默认 dry-run 仅预览）')
    phase_group = parser.add_mutually_exclusive_group()
    phase_group.add_argument('--phase1', action='store_true', default=True,
                             help='阶段1：仅处理六项全 5 的占位精灵（默认）')
    phase_group.add_argument('--phase2', action='store_true',
                             help='阶段2：处理所有 Bwiki HTML 与 DB 不一致的精灵')
    args = parser.parse_args()

    phase_name = "阶段2治本" if args.phase2 else "阶段1治标"
    print("=" * 60)
    print(f"回填种族值（Bwiki HTML 权威覆盖 DB）— {phase_name}")
    print("=" * 60)
    print(f"DB: {args.db}")
    print(f"Bwiki HTML 缓存目录: {BWIKI_HTML_CACHE_DIR}")
    print(f"模式: {'EXECUTE（实际回填）' if args.execute else 'dry-run（仅预览）'}")

    if not BWIKI_HTML_CACHE_DIR.exists():
        print(f"\n✗ Bwiki HTML 缓存目录不存在: {BWIKI_HTML_CACHE_DIR}")
        print("  请先运行 update_bwiki_data.py 抓取 Bwiki 页面生成缓存。")
        sys.exit(1)

    conn = sqlite3.connect(str(args.db), timeout=5.0)
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.row_factory = sqlite3.Row

    # 1. 查询目标精灵
    if args.phase2:
        # 阶段2：全量精灵，逐条对比 Bwiki HTML
        cur = conn.execute("""
            SELECT form_uid, pokedex_no, pet_name, form_name, form_type,
                   hp, attack, magic_attack, defense, magic_defense, speed, stat_total
            FROM pet_forms
            ORDER BY pokedex_no
        """)
        targets = cur.fetchall()
        print(f"\n[1/4] 阶段2模式：全量扫描 {len(targets)} 条精灵，逐条对比 Bwiki HTML")
    else:
        # 阶段1：仅六项全 5
        cur = conn.execute("""
            SELECT form_uid, pokedex_no, pet_name, form_name, form_type,
                   hp, attack, magic_attack, defense, magic_defense, speed, stat_total
            FROM pet_forms
            WHERE hp = ? AND attack = ? AND magic_attack = ?
              AND defense = ? AND magic_defense = ? AND speed = ?
            ORDER BY pokedex_no
        """, (PLACEHOLDER_VALUE,) * 6)
        targets = cur.fetchall()
        print(f"\n[1/4] DB 命中六项全 {PLACEHOLDER_VALUE} 的精灵: {len(targets)} 条")

    if not targets:
        print("  无需修复，退出。")
        conn.close()
        return

    # 2. 逐条解析 Bwiki HTML 缓存，构建更新列表
    print(f"\n[2/4] 解析 Bwiki HTML 缓存并构建 diff...")
    updates: list[dict] = []
    skipped_no_cache = 0
    skipped_parse_fail = 0
    skipped_sum_mismatch = 0
    skipped_no_diff = 0  # 阶段2：HTML 与 DB 一致，无需更新

    for row in targets:
        pet_name = row['pet_name']
        form_name = row['form_name'] or ''
        html_path = find_html_cache(pet_name, form_name)
        if html_path is None:
            skipped_no_cache += 1
            continue

        new_stats = parse_stats_from_html(html_path)
        if new_stats is None:
            skipped_parse_fail += 1
            continue

        # 阶段2：对比 DB 现值与 HTML 解析值，一致则跳过
        if args.phase2:
            old_stats = {f: row[f] for _, f in STAT_KEY_MAP}
            if old_stats == new_stats:
                skipped_no_diff += 1
                continue

        new_sum = sum(new_stats.values())
        stat_total = row['stat_total']
        sum_match = (stat_total is None) or (new_sum == stat_total)

        diff = {
            'form_uid': row['form_uid'],
            'pokedex_no': row['pokedex_no'],
            'pet_name': pet_name,
            'form_name': form_name,
            'old': {f: row[f] for _, f in STAT_KEY_MAP},
            'new': new_stats,
            'stat_total': stat_total,
            'new_sum': new_sum,
            'sum_match': sum_match,
            'html_file': html_path.name,
        }
        updates.append(diff)

        status = '✓' if sum_match else '⚠'
        print(f"  {status} [{row['pokedex_no']}] {pet_name}({form_name or 'default'})"
              f" — {diff['old']} → {new_stats}"
              f" | sum={new_sum}, stat_total={stat_total}"
              f"{' (匹配)' if sum_match else ' (不匹配!)'}"
              f" [{html_path.name}]")

        if not sum_match:
            skipped_sum_mismatch += 1

    print(f"\n  待更新: {len(updates)} 条")
    print(f"  跳过(无缓存): {skipped_no_cache}")
    print(f"  跳过(解析失败): {skipped_parse_fail}")
    if args.phase2:
        print(f"  跳过(HTML=DB 一致): {skipped_no_diff}")
    print(f"  警告(sum != stat_total): {skipped_sum_mismatch}")

    if not updates:
        print("\n无可回填数据，退出。")
        conn.close()
        return

    # 3. 执行回填（单事务）
    if not args.execute:
        print(f"\n[3/4] dry-run 模式，不实际修改。如需执行请加 --execute")
    else:
        print(f"\n[3/4] 执行回填（单事务，{len(updates)} 条）...")
        try:
            conn.execute("BEGIN")
            for u in updates:
                conn.execute("""
                    UPDATE pet_forms
                    SET hp = ?, attack = ?, magic_attack = ?,
                        defense = ?, magic_defense = ?, speed = ?,
                        stat_total = ?
                    WHERE form_uid = ?
                """, (
                    u['new']['hp'], u['new']['attack'], u['new']['magic_attack'],
                    u['new']['defense'], u['new']['magic_defense'], u['new']['speed'],
                    u['new_sum'],
                    u['form_uid'],
                ))
            conn.commit()
            print(f"  ✓ 已更新 {len(updates)} 条记录")
        except Exception as e:
            conn.rollback()
            err_msg = str(e)
            print(f"  ✗ 事务失败，已回滚: {err_msg}")
            if 'locked' in err_msg.lower():
                print("\n  ⚠ 数据库被锁定。可能原因：")
                print("    - loy_showdown 桌面应用正在运行（持有数据库连接）")
                print("    - DB Browser for SQLite 等工具打开了数据库")
                print("    请关闭上述应用后重试。")
            conn.close()
            sys.exit(1)

    # 4. 验证
    print(f"\n[4/4] 修改后验证")
    cur = conn.execute("""
        SELECT COUNT(*) AS cnt
        FROM pet_forms
        WHERE hp = ? AND attack = ? AND magic_attack = ?
          AND defense = ? AND magic_defense = ? AND speed = ?
    """, (PLACEHOLDER_VALUE,) * 6)
    remaining = cur.fetchone()['cnt']
    print(f"  剩余六项全 {PLACEHOLDER_VALUE} 的精灵: {remaining}")

    cur = conn.execute("""
        SELECT COUNT(*) AS cnt
        FROM pet_forms
        WHERE stat_total IS NOT NULL
          AND stat_total != (hp + attack + magic_attack + defense + magic_defense + speed)
    """)
    mismatch = cur.fetchone()['cnt']
    print(f"  全库 stat_total != 六项之和 的精灵: {mismatch}")

    conn.close()
    print("\n完成。")


if __name__ == '__main__':
    main()
