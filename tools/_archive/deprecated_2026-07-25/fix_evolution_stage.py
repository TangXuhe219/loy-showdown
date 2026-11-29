"""自动修复所有形态的 evolution_stage，使其符合进化链规则。

修复规则（适用于所有情况，不硬编码任何特定家族）：
1. 非 leader 形态（default/variant）：
   stage = parent stage + 1（evolves_from_id=None → 1）
   完全依赖 evolves_from_id 父子链，支持分支进化（同源多子同阶）
2. leader 形态：
   stage = max(同家族 default/variant stage) + 1
   遵循数据库注释规则：leader 形态比最高阶还高一阶
   （例：罗隐 default=3，深渊罗隐 leader=4；
    鸭吉吉 variant=1，鸭吉吉国王 leader=2）

与 fix_leader_stage.py 的区别：
- fix_leader_stage.py 只修复 leader 形态的 stage
- 本脚本修复所有形态（含 default/variant 的分支进化 stage 错误）
  例：岚鸟 variant stage=1（应=3）、黑羽夫人 default stage=4（应=3，分支同阶）

使用方法：
  python tools/fix_evolution_stage.py --dry-run    # 预览
  python tools/fix_evolution_stage.py              # 实际执行（修复种子 DB）
  python tools/fix_evolution_stage.py --db <path>  # 修复指定数据库

数据安全：
- 只修改 evolution_stage 字段
- 不修改 pokedex_no / pet_name / form_name（数据安全红线）
- 单事务执行，异常 ROLLBACK
- 数据一致时跳过 UPDATE（避免无谓写入）
"""
import argparse
import sqlite3
import shutil
from pathlib import Path
from datetime import datetime

from bump_seed_version import bump_version

# 默认修复项目根目录的种子数据库
DEFAULT_DB = Path(r'D:\VScodeWorkspace\loy_showdown\loy_showdown.sqlite')
# 运行时数据库（可通过 --db runtime 快捷指定）
RUNTIME_DB = Path(
    r'C:\Users\Administrator\AppData\Roaming\com.loyshowdown\Loy Showdown\loy_showdown.sqlite'
)


def calc_normal_stage(form_id, id_to_row, visited=None):
    """递归计算非 leader 形态的 stage（根据 evolves_from_id 链）。

    Args:
        form_id: 当前形态 id
        id_to_row: {id: (id, form_type, evolves_from_id, evolution_stage)} 映射
        visited: 循环引用保护（内部使用）

    Returns:
        正确的 stage 值；None 表示无法计算（循环引用或数据缺失）
    """
    if visited is None:
        visited = set()
    if form_id in visited:
        return None  # 循环引用保护
    visited.add(form_id)
    row = id_to_row.get(form_id)
    if row is None:
        return None
    from_id = row[2]  # evolves_from_id
    if from_id is None:
        return 1  # 根节点
    parent_stage = calc_normal_stage(from_id, id_to_row, visited)
    if parent_stage is None:
        return None
    return parent_stage + 1


def collect_updates(cur):
    """收集所有需要修复的 stage 数据。

    Returns:
        list of (id, family_id, form_type, pet_name, form_name, old_stage, new_stage)
    """
    families = cur.execute(
        'SELECT DISTINCT family_id FROM pet_forms '
        'WHERE family_id IS NOT NULL ORDER BY family_id'
    ).fetchall()

    updates = []

    for (family_id,) in families:
        rows = cur.execute(
            'SELECT id, form_type, evolves_from_id, evolution_stage, pet_name, form_name '
            'FROM pet_forms WHERE family_id = ? AND is_used = 1 ORDER BY id',
            (family_id,)
        ).fetchall()

        id_to_row = {r[0]: r for r in rows}

        # 第一轮：计算非 leader 形态的正确 stage
        correct_stages = {}
        max_normal_stage = 0
        for r in rows:
            (fid, ftype, from_id, stage, _, _) = r
            if ftype != 'leader':
                cs = calc_normal_stage(fid, id_to_row)
                if cs is not None:
                    correct_stages[fid] = cs
                    if cs > max_normal_stage:
                        max_normal_stage = cs

        # 第二轮：计算 leader 形态的正确 stage
        # leader stage = max(同家族 default/variant stage) + 1
        # 若家族无 default/variant（极端情况），leader stage = 1
        for r in rows:
            (fid, ftype, from_id, stage, _, _) = r
            if ftype == 'leader':
                correct_stages[fid] = (
                    max_normal_stage + 1 if max_normal_stage > 0 else 1
                )

        # 收集需要更新的行（stage 不一致时）
        for r in rows:
            (fid, ftype, from_id, stage, pet_name, form_name) = r
            cs = correct_stages.get(fid)
            if cs is None:
                continue
            if stage != cs:
                updates.append(
                    (fid, family_id, ftype, pet_name, form_name, stage, cs)
                )

    return updates


def fix_database(db_path, dry_run=False):
    """修复数据库中的 evolution_stage。

    Args:
        db_path: 数据库文件路径
        dry_run: True 时只预览，不实际修改

    Returns:
        更新行数
    """
    print(f'数据库: {db_path}')
    if not Path(db_path).exists():
        print(f'  ❌ 文件不存在')
        return 0

    conn = sqlite3.connect(str(db_path), timeout=30)
    cur = conn.cursor()

    updates = collect_updates(cur)

    print(f'需修复的形态: {len(updates)} 个')
    if not updates:
        conn.close()
        return 0

    # 显示变更明细
    print(f'\n  {"id":>4} | {"family":<12} | {"type":<8} | {"name":<10} | '
          f'{"form_name":<14} | {"old":>4} → {"new":>4}')
    print('  ' + '-' * 78)
    for id_, fid, ftype, name, fname, old, new in updates:
        print(f'  {id_:>4} | {fid:<12} | {ftype:<8} | {name:<10} | '
              f'{(fname or "NULL"):<14} | {str(old or "NULL"):>4} → {new:>4}')

    if not dry_run:
        # 备份
        ts = datetime.now().strftime('%Y%m%d_%H%M%S')
        backup = f'{db_path}.bak_evo_stage_{ts}'
        shutil.copy2(db_path, backup)
        print(f'\n  备份: {backup}')

        # 单事务执行更新
        cur.execute('BEGIN')
        try:
            for id_, fid, ftype, name, fname, old, new in updates:
                cur.execute(
                    'UPDATE pet_forms SET evolution_stage=? WHERE id=?',
                    (new, id_)
                )
            cur.execute('COMMIT')
            print(f'  ✅ 数据库已更新 {len(updates)} 行')
        except Exception as e:
            cur.execute('ROLLBACK')
            print(f'  ❌ 失败已回滚: {e}')
            conn.close()
            return 0
    else:
        print(f'\n  [DRY-RUN] 未实际修改数据库')

    conn.close()
    return len(updates)


def main():
    parser = argparse.ArgumentParser(
        description='修复所有形态的 evolution_stage（通用版，含分支进化）'
    )
    parser.add_argument(
        '--db',
        default=str(DEFAULT_DB),
        help='目标数据库路径（默认：种子 DB；可用 "runtime" 快捷指定运行时 DB）'
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='预览模式，不实际修改'
    )
    args = parser.parse_args()

    db_arg = args.db
    if db_arg == 'runtime':
        db_path = RUNTIME_DB
    else:
        db_path = Path(db_arg)

    print('=' * 60)
    print(f'evolution_stage 修复任务 {datetime.now().isoformat(timespec="seconds")}')
    print(f'规则：')
    print(f'  非 leader 形态：stage = parent stage + 1（from_id=None → 1）')
    print(f'  leader 形态：stage = max(同家族 default/variant stage) + 1')
    print('=' * 60)

    fix_database(db_path, dry_run=args.dry_run)

    # 修复种子 DB 后自动 bump 版本号，触发 App 启动时自动同步
    # 只在非 dry-run、且修复的是种子 DB 时触发
    # （有更新时 fix_database 内部已打印变更明细，无更新也 bump 一次以确保
    #   种子 DB 的其他手动修改能同步到运行时 DB）
    if not args.dry_run and Path(db_path).resolve() == DEFAULT_DB.resolve():
        print('\n  更新 seed_data_version 触发 App 自动同步...')
        bump_version(Path(db_path))

    print('\n完成')


if __name__ == '__main__':
    main()
