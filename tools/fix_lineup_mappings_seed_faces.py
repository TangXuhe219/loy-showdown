"""阵容码映射数据面三库收敛（ADR-063 D1 / DBT-DATA-018 收敛路径②③）。

背景：fix_lineup_mappings.py（v1）与 fix_lineup_mappings_v2.py 只写
.dev_data/loy_showdown.sqlite，Android APK 数据面（assets/seed_data/seed_rust.db）
与 seed.db 从未同步——飞飞钥 3753 反查在 Android 端一直失败；v2 批次被种子重导
冲掉后从未复跑。本脚本把 v1+v2 修复清单（从两个脚本 import，单一来源防分叉）
幂等同步到三库，并执行 DBT-DATA-018 收敛路径②的 map 脏行清理：

1. v1+v2+v3 技能/精灵映射修复（UPDATE/INSERT，已正确则 SKIP）
0. W-2 缺失形态行补建（ADR-225 §8：pet_forms 行 + 映射改指，行已在则采纳现 uid）
2. pet_forms.game_pet_id 回填（导出源头字段，防种子重导冲掉）
3. map 脏行清理（按 pak 实证）：
   - 删 packet 污染行：game_base_conf_id < 1000（游戏 ID 空间 pak 实证 ≥3001，
     此段是本地包内序号 packet_form_id 泄漏，台账登记 69 行、实测三库各 70 行）
   - 删占位假 id 行：103005（pak 中 name='103005' 且 implemented=false，
     非任何精灵真身 id，其当前映射指向圣水迪莫=错误归属）
   - 纠正串号行（pak 键位实证，真身形态在库且 game_pet_id 已正确）：
     3279 → 雪绒鸟·春天的样子（原错挂本来的样子 uid）
     3283 → 冬羽雀·夏天的样子（原错挂秋天的样子 uid）
     3286 → 岚鸟·夏天的样子（原错挂秋天的样子 uid）
     3478 → 香草甜甜·杨桃饰品（原错挂蓝莓饰品 uid）
   - 保留 8701/19000004（pak 同名同形 implemented=false 别名，解析到真主，
     导出已按正典绕开，处置留 DBT-DATA-018 专项）

安全：每库单事务（BEGIN/COMMIT，异常 ROLLBACK）；幂等（已正确 SKIP）；
写入前逐项 before/after 日志；串号纠正带守卫（目标形态名/真主 id 不符则跳过）。

使用方式：
    python tools/fix_lineup_mappings_seed_faces.py            # 三库全部执行
    python tools/fix_lineup_mappings_seed_faces.py --dry-run  # 只打印不写入
"""
from __future__ import annotations

import argparse
import sqlite3
import sys
import time
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parent
sys.path.insert(0, str(TOOLS_DIR))

# 修复清单单一来源：从 v1/v2/v3 脚本 import，禁止在本脚本复写第二份（L2-011）
from fix_lineup_mappings import SKILL_MAP_FIXES as V1_SKILL_FIXES, PET_MAP_FIXES as V1_PET_FIXES
from fix_lineup_mappings_v2 import SKILL_MAP_FIXES as V2_SKILL_FIXES, PET_MAP_FIXES as V2_PET_FIXES
from fix_lineup_mappings_v3 import (
    SKILL_MAP_FIXES as V3_SKILL_FIXES,
    PET_MAP_FIXES as V3_PET_FIXES,
    MISSING_FORM_ROW_FIXES,
)

ALL_SKILL_FIXES = V1_SKILL_FIXES + V2_SKILL_FIXES + V3_SKILL_FIXES
# v1 条目 = (game_base_conf_id, pet_name, form_uid)；v2/v3 条目多一个 form_name 字段，取齐为三元组
ALL_PET_FIXES = (
    list(V1_PET_FIXES)
    + [(g, n, u) for g, n, _f, u in V2_PET_FIXES]
    + [(g, n, u) for g, n, _f, u in V3_PET_FIXES]
)

DB_PATHS = [
    REPO_ROOT / '.dev_data' / 'loy_showdown.sqlite',
    REPO_ROOT / 'assets' / 'seed_data' / 'seed.db',
    REPO_ROOT / 'assets' / 'seed_data' / 'seed_rust.db',
]

# 串号行纠正（pak 键位实证 2026-09-25，见 ADR-063 §D1）：
# (game_base_conf_id, expected_pet_name, expected_form_name, expected_uid)
# 守卫：目标形态必须 (pet_name, form_name, game_pet_id==gid) 三重匹配才写入。
SERIAL_ROW_FIXES = [
    (3279, '雪绒鸟', '春天的样子', 'ab03ffa9e4da9c63'),
    (3283, '冬羽雀', '夏天的样子', '627e7586cb369746'),
    (3286, '岚鸟', '夏天的样子', 'd2fe87c2414096b0'),
    (3478, '香草甜甜', '杨桃饰品', '64b2585a0fe8af76'),
]

# 占位假 id 行（pak implemented=false 且非任何精灵真身）→ 删除
FAKE_ID_ROWS = [103005]

PACKET_POLLUTION_MAX_ID = 1000  # gid<1000 = 本地包内序号（pak 实证游戏空间 ≥3001）


def current_skill_mapping(conn: sqlite3.Connection, game_skill_id: int):
    cur = conn.cursor()
    cur.execute(
        'SELECT g.local_skill_uid, s.name '
        'FROM game_skill_id_maps g '
        'LEFT JOIN skills s ON s.skill_uid = g.local_skill_uid '
        'WHERE g.game_skill_id = ?',
        (game_skill_id,),
    )
    row = cur.fetchone()
    return (row[0], row[1]) if row else (None, None)


def current_pet_mapping(conn: sqlite3.Connection, game_base_conf_id: int):
    cur = conn.cursor()
    cur.execute(
        'SELECT g.local_pet_form_uid, pf.pet_name '
        'FROM game_pet_id_maps g '
        'LEFT JOIN pet_forms pf ON pf.form_uid = g.local_pet_form_uid '
        'WHERE g.game_base_conf_id = ?',
        (game_base_conf_id,),
    )
    row = cur.fetchone()
    return (row[0], row[1]) if row else (None, None)


def ensure_missing_form_rows(
    conn: sqlite3.Connection,
    dry_run: bool,
    uid_adoption: dict[str, str],
) -> None:
    """W-2（ADR-225 §8）：补建缺失形态行（幂等）。

    行已存在：uid 一致则 SKIP；uid 为 NULL（历史坏行）则就地修复为清单 uid；
    其余（管道自建行）采纳现 uid（写入 uid_adoption，供后续映射修复改指）。
    禁止重复插入；form_uid 必在插入列（曾漏写致 NULL uid 行，2026-10-29 修复）；
    其余 fields 只写有据列（按各库 pragma 求交集），未列出的列一律 NULL（不抄模板行，L1-019）。
    """
    if not MISSING_FORM_ROW_FIXES:
        return
    cols = {r[1] for r in conn.execute('PRAGMA table_info(pet_forms)')}
    for spec in MISSING_FORM_ROW_FIXES:
        pet_name, form_name = spec['pet_name'], spec['form_name']
        cur = conn.execute(
            'SELECT form_uid FROM pet_forms WHERE pet_name = ? AND form_name = ?',
            (pet_name, form_name),
        )
        row = cur.fetchone()
        if row is not None:
            if row[0] == spec['form_uid']:
                print(f"  ⏭️ {pet_name}·{form_name} 行已在（uid 一致）")
            elif row[0] is None:
                print(f"  🔧 {pet_name}·{form_name} 历史坏行 uid=NULL，就地修复为 {spec['form_uid']}")
                if not dry_run:
                    conn.execute(
                        'UPDATE pet_forms SET form_uid = ? WHERE pet_name = ? AND form_name = ?',
                        (spec['form_uid'], pet_name, form_name),
                    )
            else:
                uid_adoption[spec['form_uid']] = row[0]
                print(f'  🔁 {pet_name}·{form_name} 行已存在（{row[0]}），映射采纳现 uid')
            continue
        fields = {'form_uid': spec['form_uid']}
        fields.update({k: v for k, v in spec['fields'].items() if k in cols})
        dropped = sorted(set(spec['fields']) - cols)
        cols_sql = ', '.join(fields)
        ph = ', '.join('?' for _ in fields)
        extra = f'，该库缺列丢弃: {dropped}' if dropped else ''
        print(f"  ➕ 补建形态行 {pet_name}·{form_name}（{spec['form_uid']}，{len(fields)} 列）{extra}")
        if not dry_run:
            conn.execute(
                f'INSERT INTO pet_forms ({cols_sql}) VALUES ({ph})',
                tuple(fields.values()),
            )


def fix_db(db_path: Path, dry_run: bool) -> int:
    """单库收敛。返回失败项数（0=全绿）。"""
    if not db_path.exists():
        print(f'❌ 数据库不存在，跳过: {db_path}', file=sys.stderr)
        return 1

    print(f'\n════ 数据库: {db_path} ════')
    conn = sqlite3.connect(db_path)
    conn.execute('BEGIN')
    ok = skip = fail = 0
    # schema 探测：seed_rust.db（Rust 面导出）无 game_skill_id_maps——技能 id 即
    # game_skill_id 直查 skills，无需映射层；该相跳过（与 FFI query_skill_by_game_id 一致）。
    tables = {
        r[0]
        for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' "
            "AND name IN ('game_skill_id_maps','game_pet_id_maps','pet_forms','skills')"
        ).fetchall()
    }
    try:
        # ── 0. 缺失形态行补建（W-2，ADR-225 §8；先于映射修复，行已在则采纳现 uid） ──
        print('── 缺失形态行补建（W-2）──')
        uid_adoption: dict[str, str] = {}
        ensure_missing_form_rows(conn, dry_run, uid_adoption)

        # ── 1. 技能映射修复（v1+v2 并集；无映射表的库跳过） ──
        print('── 技能映射（v1+v2 并集）──')
        if 'game_skill_id_maps' not in tables:
            print('  ⏭️ 无 game_skill_id_maps 表（技能 id 即 game id 直查），跳过')
        else:
            for game_skill_id, expected_name, expected_uid, fix_type in ALL_SKILL_FIXES:
                old_uid, old_name = current_skill_mapping(conn, game_skill_id)
                if old_uid == expected_uid:
                    skip += 1
                    continue
                if fix_type == 'UPDATE' and old_uid is not None:
                    print(f'  🔧 {game_skill_id}: "{old_name}"({old_uid}) → {expected_name}({expected_uid})')
                    if not dry_run:
                        conn.execute(
                            'UPDATE game_skill_id_maps SET local_skill_uid = ? WHERE game_skill_id = ?',
                            (expected_uid, game_skill_id),
                        )
                else:
                    # INSERT / 原缺失改 INSERT OR REPLACE（幂等）
                    print(f'  ➕ {game_skill_id}: → {expected_name}({expected_uid})')
                    if not dry_run:
                        conn.execute(
                            'INSERT OR REPLACE INTO game_skill_id_maps '
                            '(game_skill_id, local_skill_uid) VALUES (?, ?)',
                            (game_skill_id, expected_uid),
                        )
                ok += 1

        # ── 2. 精灵映射修复（v1+v2+v3 并集） ──
        print('── 精灵映射（v1+v2+v3 并集）──')
        for game_base_conf_id, expected_name, expected_uid in ALL_PET_FIXES:
            expected_uid = uid_adoption.get(expected_uid, expected_uid)
            old_uid, old_name = current_pet_mapping(conn, game_base_conf_id)
            if old_uid == expected_uid:
                skip += 1
                continue
            print(f'  🔧 {game_base_conf_id}: "{old_name}"({old_uid}) → {expected_name}({expected_uid})')
            if not dry_run:
                # UPDATE-then-INSERT：seed_rust.db 的 game_pet_id_maps 无 game_base_conf_id
                # 主键，INSERT OR REPLACE 会追加重复行（2026-10-29 W-2 实证），改显式二段。
                cur = conn.execute(
                    'SELECT 1 FROM game_pet_id_maps WHERE game_base_conf_id = ?',
                    (game_base_conf_id,),
                )
                if cur.fetchone():
                    conn.execute(
                        'UPDATE game_pet_id_maps SET local_pet_form_uid = ? '
                        'WHERE game_base_conf_id = ?',
                        (expected_uid, game_base_conf_id),
                    )
                else:
                    conn.execute(
                        'INSERT INTO game_pet_id_maps '
                        '(game_base_conf_id, local_pet_form_uid) VALUES (?, ?)',
                        (game_base_conf_id, expected_uid),
                    )
            ok += 1

        # ── 3. pet_forms.game_pet_id 回填（导出源头字段，幂等） ──
        print('── pet_forms.game_pet_id 回填 ──')
        for game_base_conf_id, expected_name, expected_uid in ALL_PET_FIXES:
            expected_uid = uid_adoption.get(expected_uid, expected_uid)
            cur = conn.cursor()
            cur.execute(
                'SELECT game_pet_id, pet_name FROM pet_forms WHERE form_uid = ?',
                (expected_uid,),
            )
            row = cur.fetchone()
            if row is None:
                print(f'  ⚠️ pet_forms 无 form_uid={expected_uid}（{expected_name}），跳过')
                continue
            current_id, current_name = row
            if current_id == game_base_conf_id:
                skip += 1
                continue
            print(f'  🔧 {current_name}: game_pet_id {current_id} → {game_base_conf_id}')
            if not dry_run:
                conn.execute(
                    'UPDATE pet_forms SET game_pet_id = ? WHERE form_uid = ?',
                    (game_base_conf_id, expected_uid),
                )
            ok += 1

        # ── 4. 串号行纠正（带三重守卫） ──
        print('── 串号行纠正（pak 键位实证）──')
        for gid, pet_name, form_name, expected_uid in SERIAL_ROW_FIXES:
            cur = conn.cursor()
            cur.execute(
                'SELECT form_uid, pet_name, game_pet_id FROM pet_forms '
                'WHERE form_uid = ? AND pet_name = ? AND form_name = ? AND game_pet_id = ?',
                (expected_uid, pet_name, form_name, gid),
            )
            guard = cur.fetchone()
            old_uid, old_name = current_pet_mapping(conn, gid)
            if guard is None:
                print(f'  ⚠️ {gid} 守卫不匹配（{pet_name}·{form_name} game_pet_id!={gid} 或形态缺失），跳过')
                fail += 1
                continue
            if old_uid == expected_uid:
                skip += 1
                continue
            print(f'  🔧 {gid}: "{old_name}"({old_uid}) → {pet_name}·{form_name}({expected_uid})')
            if not dry_run:
                conn.execute(
                    'UPDATE game_pet_id_maps SET local_pet_form_uid = ? WHERE game_base_conf_id = ?',
                    (expected_uid, gid),
                )
            ok += 1

        # ── 5. 脏行删除（packet 污染 + 占位假 id） ──
        print('── 脏行删除 ──')
        cur = conn.cursor()
        cur.execute('SELECT COUNT(*) FROM game_pet_id_maps WHERE game_base_conf_id < ?',
                    (PACKET_POLLUTION_MAX_ID,))
        low_count = cur.fetchone()[0]
        if low_count:
            print(f'  🗑️ packet 污染行（gid<{PACKET_POLLUTION_MAX_ID}）: {low_count} 行删除')
            if not dry_run:
                conn.execute('DELETE FROM game_pet_id_maps WHERE game_base_conf_id < ?',
                             (PACKET_POLLUTION_MAX_ID,))
            ok += 1
        else:
            skip += 1
        for fake_id in FAKE_ID_ROWS:
            old_uid, old_name = current_pet_mapping(conn, fake_id)
            if old_uid is None:
                skip += 1
                continue
            print(f'  🗑️ 占位假 id 行 {fake_id} → "{old_name}"({old_uid}) 删除（pak implemented=false）')
            if not dry_run:
                conn.execute('DELETE FROM game_pet_id_maps WHERE game_base_conf_id = ?', (fake_id,))
            ok += 1

        if dry_run:
            conn.rollback()
            print('（dry-run：已回滚，未写入）')
        else:
            conn.commit()
            # WAL 收尾：检查点截断，避免 -wal 残留随后续读取增长
            conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            print('✅ 事务已提交')
    except Exception as e:
        conn.rollback()
        print(f'❌ 异常，事务已回滚: {e}', file=sys.stderr)
        conn.close()
        return 2
    finally:
        try:
            conn.close()
        except Exception:
            pass

    print(f'  [汇总] 写入 {ok} / 跳过 {skip} / 失败 {fail}')
    return fail


def main() -> int:
    parser = argparse.ArgumentParser(description='阵容码映射数据面三库收敛（ADR-063）')
    parser.add_argument('--dry-run', action='store_true', help='只打印变更不写入')
    args = parser.parse_args()

    start = time.time()
    total_fail = 0
    for db_path in DB_PATHS:
        total_fail += fix_db(db_path, args.dry_run)

    print(f'\n════ 全部完成，总耗时 {time.time() - start:.2f}s，失败项 {total_fail} ════')
    return 0 if total_fail == 0 else 3


if __name__ == '__main__':
    sys.exit(main())
