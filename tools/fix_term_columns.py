"""一次性修复脚本：为种子 DB 补齐 display_group + is_real_term 两列并初始分类。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
功能说明
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

当种子 DB（loy_showdown.sqlite）缺少 v46 display_group 列或 v47 is_real_term 列时，
运行本脚本可一次性补齐：

1. display_group（v46）：
   - 列不存在时添加（TEXT NOT NULL DEFAULT 'other'）
   - 按关键词自动分类（印记/天气/减益/增益/其他）
   - 已有非 'other' 值保留（不覆盖人工调整）

2. is_real_term（v47）：
   - 列不存在时添加（BOOLEAN NOT NULL DEFAULT 1）
   - 默认全部为 1（true，真实名词）
   - 自动将 category='world' 的术语标记为 0（false，PVE 专用）
   - 已有 0 值保留（不覆盖人工调整）

运行后打印完整分类统计和各分组术语列表，方便人工审核。

安全保证：
- 幂等：列已存在时跳过 ADD COLUMN
- display_group 保留：已有非 'other' 值不被覆盖
- is_real_term 保留：已有 0 值不被覆盖
- 单事务执行，异常自动 ROLLBACK

用法：
    python tools/fix_term_columns.py [--db DB_PATH] [--dry-run]

示例：
    # 默认：修复种子 DB
    python tools/fix_term_columns.py

    # 试运行（只打印不写入）
    python tools/fix_term_columns.py --dry-run

    # 指定数据库
    python tools/fix_term_columns.py --db path/to/runtime.sqlite
"""
import argparse
import os
import sqlite3
import sys

# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

# 默认数据库路径（权威开发库 .dev_data/ 的种子 DB）
DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# ══════════════════════════════════════════════════════════════
# display_group 关键词分类规则（与 import_term_glossary.py 共用逻辑）
# ══════════════════════════════════════════════════════════════

_MARK_KW = ['印记']
_WEATHER_KW = [
    '天气', '沙暴', '雨天', '暴风雪', '晴天', '雷鸣', '雪天', '冰雹', '光天',
]
_DEBUFF_KW = [
    '中毒', '灼烧', '冻结', '麻痹', '寄生', '减益', '负面', '眩晕', '混乱', '恐惧',
]
_BUFF_KW = [
    '增益', '蓄力', '加速', '护盾', '强化', '正面',
]


def get_display_group(term: str, desc: str) -> str:
    """根据术语名和描述分配展示分组（5类）。

    两阶段匹配：先检查术语名（精确），再检查描述（宽泛）。
    避免术语名是"增益"/"减益"/"雷鸣"等但描述中提到"印记"时被误分为 mark。

    与 import_term_glossary.py 的 get_display_group 逻辑一致。
    """
    # ── 阶段1：检查术语名（更精确）──
    if '印记' in term:
        return 'mark'
    if any(k in term for k in _WEATHER_KW):
        return 'weather'
    if '减益' in term or any(k in term for k in _DEBUFF_KW):
        return 'debuff'
    if '增益' in term or any(k in term for k in _BUFF_KW):
        return 'buff'

    # ── 阶段2：术语名不匹配时，检查描述文本（更宽泛）──
    text = f'{term}{desc}'
    if '印记' in desc:
        return 'mark'
    if '天气' in text:
        return 'weather'
    if any(k in text for k in _DEBUFF_KW):
        return 'debuff'
    if any(k in text for k in _BUFF_KW):
        return 'buff'

    return 'other'


# ══════════════════════════════════════════════════════════════
# 核心逻辑
# ══════════════════════════════════════════════════════════════

def check_column_exists(cur: sqlite3.Cursor, table: str, column: str) -> bool:
    """检查指定表的列是否存在。"""
    cur.execute(f'PRAGMA table_info({table})')
    cols = [r[1] for r in cur.fetchall()]
    return column in cols


def add_column_if_missing(
    cur: sqlite3.Cursor,
    table: str,
    column: str,
    ddl_type: str,
) -> bool:
    """幂等添加列。返回 True 表示新增了列，False 表示已存在。"""
    if check_column_exists(cur, table, column):
        return False
    cur.execute(f'ALTER TABLE {table} ADD COLUMN {column} {ddl_type}')
    return True


def classify_display_group(cur: sqlite3.Cursor) -> dict:
    """按关键词分类所有术语的 display_group。

    保留策略：已有非 'other' 值不被覆盖（尊重人工调整）。

    Returns:
        统计字典 {'mark': N, 'buff': N, 'debuff': N, 'weather': N, 'other': N}
    """
    cur.execute('SELECT uid, term, description, display_group FROM term_glossaries')
    rows = cur.fetchall()

    stats = {'mark': 0, 'buff': 0, 'debuff': 0, 'weather': 0, 'other': 0}
    for uid, term, desc, current_dg in rows:
        # 保留策略：已有非 'other' 值不覆盖
        if current_dg != 'other':
            stats[current_dg] = stats.get(current_dg, 0) + 1
            continue

        dg = get_display_group(term, desc or '')
        cur.execute(
            'UPDATE term_glossaries SET display_group = ? WHERE uid = ?',
            (dg, uid),
        )
        stats[dg] += 1

    return stats


def classify_is_real_term(cur: sqlite3.Cursor) -> dict:
    """自动标记 PVE 专用术语的 is_real_term。

    规则：
    - category='world' 的术语自动标记为 0（false，PVE 专用）
    - 其他分类保持默认 1（true，真实名词）
    - 已有 0 值不被覆盖（保留人工调整）

    Returns:
        {'marked_pve': N, 'already_pve': N, 'real': N}
    """
    cur.execute(
        'SELECT uid, term, category, is_real_term FROM term_glossaries '
        "WHERE category = 'world'"
    )
    world_rows = cur.fetchall()

    marked_pve = 0
    already_pve = 0

    for uid, term, category, current_irt in world_rows:
        if current_irt == 0:
            # 已标记为 PVE，跳过
            already_pve += 1
            continue
        cur.execute(
            'UPDATE term_glossaries SET is_real_term = 0 WHERE uid = ?',
            (uid,),
        )
        marked_pve += 1

    # 统计真实名词数量
    cur.execute('SELECT COUNT(*) FROM term_glossaries WHERE is_real_term = 1')
    real_count = cur.fetchone()[0]

    return {
        'marked_pve': marked_pve,
        'already_pve': already_pve,
        'real': real_count,
    }


def print_statistics(cur: sqlite3.Cursor, dg_stats: dict, irt_stats: dict) -> None:
    """打印完整分类统计和术语列表。"""
    # ── display_group 统计 ──
    print('\n' + '=' * 60)
    print('display_group 分类统计')
    print('=' * 60)
    total = sum(dg_stats.values())
    print(f'总计: {total} 条')
    for group, label in [
        ('mark', '印记'), ('buff', '增益'), ('debuff', '减益'),
        ('weather', '天气'), ('other', '其他'),
    ]:
        count = dg_stats.get(group, 0)
        print(f'  {label:4s} ({group:7s}): {count}')

    # ── is_real_term 统计 ──
    print('\n' + '=' * 60)
    print('is_real_term 分类统计')
    print('=' * 60)
    cur.execute('SELECT COUNT(*) FROM term_glossaries')
    total_terms = cur.fetchone()[0]
    cur.execute('SELECT COUNT(*) FROM term_glossaries WHERE is_real_term = 1')
    real_terms = cur.fetchone()[0]
    cur.execute('SELECT COUNT(*) FROM term_glossaries WHERE is_real_term = 0')
    pve_terms = cur.fetchone()[0]
    print(f'总计: {total_terms} 条')
    print(f'  真实名词 (is_real_term=1): {real_terms}')
    print(f'  PVE专用  (is_real_term=0): {pve_terms}')
    print(f'  本次新标记 PVE: {irt_stats["marked_pve"]}')
    print(f'  已有 PVE 标记: {irt_stats["already_pve"]}')

    # ── 各分组术语列表 ──
    print('\n' + '=' * 60)
    print('各分组术语列表（display_group）')
    print('=' * 60)
    for group, label in [
        ('mark', '印记'), ('weather', '天气'), ('debuff', '减益'),
        ('buff', '增益'), ('other', '其他'),
    ]:
        cur.execute(
            'SELECT uid, term, category, is_real_term FROM term_glossaries '
            'WHERE display_group = ? ORDER BY uid',
            (group,),
        )
        terms = cur.fetchall()
        print(f'\n── {label} ({group}) — {len(terms)} 条 ──')
        for uid, term, category, is_real in terms:
            pve_tag = ' [PVE]' if is_real == 0 else ''
            print(f'  {uid:20s} | {term:10s} | {category:10s}{pve_tag}')

    # ── PVE 专用术语完整列表 ──
    print('\n' + '=' * 60)
    print('PVE 专用术语完整列表（is_real_term=0）')
    print('=' * 60)
    cur.execute(
        'SELECT uid, term, category, display_group FROM term_glossaries '
        'WHERE is_real_term = 0 ORDER BY uid'
    )
    pve_terms = cur.fetchall()
    if pve_terms:
        for uid, term, category, dg in pve_terms:
            print(f'  {uid:20s} | {term:10s} | {category:10s} | {dg}')
    else:
        print('  （无）')

    # ── 手动调整指引 ──
    print('\n' + '=' * 60)
    print('手动调整指引')
    print('=' * 60)
    print("""
如需手动调整 display_group 或 is_real_term，可直接用 SQL 修改种子 DB：

  -- 将某术语的 display_group 改为 'mark'
  UPDATE term_glossaries SET display_group = 'mark' WHERE uid = 'desc_XXXX';

  -- 将某术语标记为 PVE 专用（隐藏）
  UPDATE term_glossaries SET is_real_term = 0 WHERE uid = 'desc_XXXX';

  -- 将某术语恢复为真实名词（显示）
  UPDATE term_glossaries SET is_real_term = 1 WHERE uid = 'desc_XXXX';

  -- 查看所有 PVE 专用术语
  SELECT uid, term FROM term_glossaries WHERE is_real_term = 0;

  -- 查看某分组的所有术语
  SELECT uid, term FROM term_glossaries WHERE display_group = 'mark';

display_group 取值：mark(印记) / buff(增益) / debuff(减益) / weather(天气) / other(其他)
is_real_term 取值：1(真实名词，显示) / 0(PVE专用，隐藏)
""")


def main():
    parser = argparse.ArgumentParser(
        description='一次性修复种子 DB 的 display_group + is_real_term 列',
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认：{DEFAULT_DB}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='只打印不写入数据库',
    )
    args = parser.parse_args()

    db_path = args.db
    if not os.path.exists(db_path):
        print(f'错误：数据库文件不存在: {db_path}')
        sys.exit(1)

    print(f'数据库: {db_path}')
    print(f'模式: {"试运行（不写入）" if args.dry_run else "写入"}')

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    # 检查表是否存在
    cur.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='term_glossaries'"
    )
    if cur.fetchone() is None:
        print('错误：term_glossaries 表不存在，请先运行 import_term_glossary.py')
        sys.exit(1)

    # 检查记录数
    cur.execute('SELECT COUNT(*) FROM term_glossaries')
    total = cur.fetchone()[0]
    print(f'当前术语数: {total}')

    if args.dry_run:
        # 试运行：只检查和打印，不写入
        print('\n[试运行模式] 以下为将要执行的操作：')

        dg_exists = check_column_exists(cur, 'term_glossaries', 'display_group')
        irt_exists = check_column_exists(cur, 'term_glossaries', 'is_real_term')

        if not dg_exists:
            print('  1. 添加 display_group 列 (TEXT NOT NULL DEFAULT \'other\')')
        else:
            print('  1. display_group 列已存在，跳过')

        if not irt_exists:
            print('  2. 添加 is_real_term 列 (BOOLEAN NOT NULL DEFAULT 1)')
        else:
            print('  2. is_real_term 列已存在，跳过')

        print('  3. 按关键词分类 display_group（保留已有非 other 值）')
        print('  4. 自动标记 world 分类为 PVE 专用（is_real_term=0）')
        print('  5. 打印统计和术语列表')

        # 即使试运行也打印当前状态
        if dg_exists:
            print('\n--- 当前 display_group 分布 ---')
            cur.execute(
                'SELECT display_group, COUNT(*) FROM term_glossaries '
                'GROUP BY display_group ORDER BY display_group'
            )
            for dg, cnt in cur.fetchall():
                print(f'  {dg:10s}: {cnt}')

        if irt_exists:
            print('\n--- 当前 is_real_term 分布 ---')
            cur.execute(
                'SELECT is_real_term, COUNT(*) FROM term_glossaries '
                'GROUP BY is_real_term'
            )
            for irt, cnt in cur.fetchall():
                label = '真实名词' if irt else 'PVE专用'
                print(f'  {label} (is_real_term={irt}): {cnt}')

        conn.close()
        return

    # ── 正式执行 ──
    try:
        with conn:  # 单事务，异常自动 ROLLBACK
            # 1. 添加 display_group 列
            dg_added = add_column_if_missing(
                cur, 'term_glossaries', 'display_group',
                "TEXT NOT NULL DEFAULT 'other'",
            )
            if dg_added:
                print('✓ 已添加 display_group 列')
            else:
                print('- display_group 列已存在')

            # 2. 添加 is_real_term 列
            irt_added = add_column_if_missing(
                cur, 'term_glossaries', 'is_real_term',
                'BOOLEAN NOT NULL DEFAULT 1',
            )
            if irt_added:
                print('✓ 已添加 is_real_term 列')
            else:
                print('- is_real_term 列已存在')

            # 3. 分类 display_group
            print('\n正在分类 display_group...')
            dg_stats = classify_display_group(cur)
            print(f'✓ display_group 分类完成')

            # 4. 标记 PVE 专用术语
            print('正在标记 PVE 专用术语 (world 分类 → is_real_term=0)...')
            irt_stats = classify_is_real_term(cur)
            print(f'✓ is_real_term 标记完成')

        # 打印统计（事务已提交）
        print_statistics(cur, dg_stats, irt_stats)

        print('\n✓ 完成！种子 DB 已更新。')
        print('  后续重新导入时，已有的人工调整会被保留（不被覆盖）。')

    except Exception as e:
        print(f'\n错误：{e}')
        raise
    finally:
        conn.close()


if __name__ == '__main__':
    main()
