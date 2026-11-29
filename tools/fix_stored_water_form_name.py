"""修复地鼠系（277/278/279）「储水期」→「储水时」形态名错配。

背景（P0 数据完整性）：
  nrc 站点图鉴对 277 地鼠 / 278 遁鼠 / 279 遁地鼠 的储水形态命名为
  「储水时的样子」，但 DB pet_forms.form_name 仍为「储水期的样子」。
  由于 update_bwiki_data._catalog_key 不做「期/时」归一化，这 3 行无法命中
  nrc 图鉴索引 → 回退 pet_form_manual_overrides.bwiki_link 的旧站（rocom）链接，
  且其中 3 条链接发生跨精灵错配（遁鼠 / 遁地鼠 / 墨鱿士），
  导致 dry-run 误报「279 遁地鼠 primary_type ground→ghost」的假红线。

修正：
  仅重命名 form_name「储水期的样子」→「储水时的样子」。

  ⚠️ form_uid 保持不变：
    DB 中 form_uid 实际是稳定的不透明标识（实测全表 588 行均与「当前内容的
    哈希」不自洽，且 pet_form_skills / team_members / matchup_matrix 等 10 张表
    以外键引用它）。重算 form_uid 会造成全量引用断裂，故本脚本不重算、
    不改 form_uid；下游引用天然保持有效，无需级联迁移。
    改名后该行的 form_uid 恰与历史「储水时」uid 一致（见
    tools/fix_dangling_pet_form_skills.py 记录）。

用法：
    python tools/fix_stored_water_form_name.py --db <path> --dry-run
    python tools/fix_stored_water_form_name.py --db <path> --confirm
"""
import argparse
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backup_db import backup_db  # noqa: E402

# 默认数据库路径（与其它 tools/*.py 保持一致；权威开发库在 .dev_data/ 下）
DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'

TARGET_POKEDEX = (277, 278, 279)
OLD_NAME = '储水期的样子'
NEW_NAME = '储水时的样子'


def find_targets(c):
    """返回待改名的行（pokedex_no / pet_name / form_uid / rowid）。"""
    ph = ', '.join('?' for _ in TARGET_POKEDEX)
    return c.execute(
        f'SELECT rowid, pokedex_no, pet_name, form_name, form_uid, primary_type '
        f'FROM pet_forms WHERE pokedex_no IN ({ph}) AND form_name = ? '
        f'ORDER BY pokedex_no',
        (*TARGET_POKEDEX, OLD_NAME),
    ).fetchall()


def check_conflicts(c):
    """检查改名后是否会撞 (pokedex_no, pet_name, form_name) 唯一索引。"""
    ph = ', '.join('?' for _ in TARGET_POKEDEX)
    return c.execute(
        f'SELECT pokedex_no, pet_name FROM pet_forms '
        f'WHERE pokedex_no IN ({ph}) AND form_name = ?',
        (*TARGET_POKEDEX, NEW_NAME),
    ).fetchall()


def main() -> int:
    parser = argparse.ArgumentParser(
        description='修复 277/278/279「储水期的样子」→「储水时的样子」（不改 form_uid）')
    parser.add_argument('--db', default=str(DB_PATH), help=f'SQLite 路径（默认: {DB_PATH}）')
    parser.add_argument('--dry-run', action='store_true', help='预览模式，不写入')
    parser.add_argument('--confirm', action='store_true', help='确认模式，单事务写入')
    args = parser.parse_args()

    if args.dry_run == args.confirm:
        print('错误：请且仅请指定 --dry-run 或 --confirm', file=sys.stderr)
        return 2

    db = Path(args.db)
    if not db.exists():
        print(f'错误：数据库不存在: {db}', file=sys.stderr)
        return 1

    print('=' * 66)
    print('fix_stored_water_form_name.py — 储水形态名错配修复')
    print('=' * 66)
    print(f'数据库: {db}')
    print(f'模式:   {"预览（不写入）" if args.dry_run else "确认（实际执行）"}')
    print()

    conn = sqlite3.connect(str(db))
    conn.execute('PRAGMA foreign_keys = OFF')
    c = conn.cursor()

    rows = find_targets(c)
    if not rows:
        print('✅ 未发现 form_name = 「储水期的样子」的目标行，无需修复')
        conn.close()
        return 0

    print(f'发现 {len(rows)} 行待改名:')
    for rowid, pno, pname, fname, uid, ptype in rows:
        print(f'  rowid={rowid} {pno} {pname} [{fname}] → [{NEW_NAME}]  '
              f'form_uid={uid}（保持不变） primary={ptype}')
    print()

    conflicts = check_conflicts(c)
    if conflicts:
        print(f'✗ 目标名已存在，改名会撞唯一索引: {conflicts}', file=sys.stderr)
        conn.close()
        return 1

    if args.dry_run:
        print('[DRY-RUN] 将执行:')
        print(f'  UPDATE pet_forms SET form_name = ? '
              f'WHERE pokedex_no IN {TARGET_POKEDEX} AND form_name = ?')
        print('  参数:', (NEW_NAME, OLD_NAME))
        print('  （form_uid / 下游表均不改动）')
        conn.close()
        return 0

    # 确认模式：先备份，再单事务写入
    backup_path = backup_db(str(db), max_keep=5)
    if backup_path is None:
        print('✗ 备份失败，已中止（安全优先）', file=sys.stderr)
        conn.close()
        return 1
    print(f'已备份: {backup_path}')
    print()

    ph = ', '.join('?' for _ in TARGET_POKEDEX)
    try:
        conn.execute('BEGIN')
        cur = c.execute(
            f'UPDATE pet_forms SET form_name = ? '
            f'WHERE pokedex_no IN ({ph}) AND form_name = ?',
            (NEW_NAME, *TARGET_POKEDEX, OLD_NAME),
        )
        if cur.rowcount != len(rows):
            raise RuntimeError(f'更新行数不符: {cur.rowcount} != {len(rows)}')
        conn.execute('COMMIT')
    except Exception as e:
        conn.execute('ROLLBACK')
        print(f'✗ 写入失败，已回滚: {e}', file=sys.stderr)
        conn.close()
        return 1

    print(f'✓ 已提交，更新 {cur.rowcount} 行')
    # 复核
    after = c.execute(
        f'SELECT pokedex_no, pet_name, form_name, form_uid FROM pet_forms '
        f'WHERE pokedex_no IN ({ph}) AND form_name = ? ORDER BY pokedex_no',
        (*TARGET_POKEDEX, NEW_NAME),
    ).fetchall()
    print('复核结果:')
    for pno, pname, fname, uid in after:
        print(f'  {pno} {pname} [{fname}] form_uid={uid}')
    conn.close()
    print('恢复方法: python tools/restore_db.py --backup ' + Path(backup_path).name)
    return 0


if __name__ == '__main__':
    sys.exit(main())
