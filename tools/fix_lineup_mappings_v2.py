"""阶段 1 v2 数据清洗：修复 verify_lineup_complete.py 在阶段 1 v1 后发现的剩余问题。

修复清单（用户确认 2026-07-31，以阵容码备注为唯一真相源）：
1. 4 个剩余错误/缺失技能映射：
   - 7110260: 当前"引雷"(uid=980c5b0850dc1c35) → 期望"增程电池"(uid=e419046690854532)
     * 原因：v1 脚本用 INSERT OR IGNORE 但该 game_skill_id 已有错误映射，静默跳过
   - 7070290: 当前"相位移动"(uid=8560651bbaf28e9e) → 期望"过山车"(uid=d7157449124e23fa)
     * 原因：v1 清洗 counter_skill_ids.json 后，原被遮蔽的错误映射才暴露
   - 7130330: 当前"虫蛊"(uid=43b460367b88985a) → 期望"振翅"(uid=f5e312374dbfa455)
     * 原因：同上
   - 7150360: 缺失映射 → 期望"试飞"(uid=e03e7d2fac5db09a)
     * 原因：同上（v1 清洗后无映射存在）

2. 1 个缺失精灵映射：
   - 3332: 缺失 → 期望"千棘盔(本来的样子)"(form_uid=8e4f3f11603f3c38)
     * 依据：github_references/.../pets/千棘盔（本来的样子）.json 的技能列表
       "防御, 甩水, 蓄水, 腐蚀酸液, 腐化, 许愿星, 疫病吐息, 泡沫幻影, 毒液渗透,
        毒雾, 涌泉, 盐水浴, 感染病" 完全包含阵容码 1 备注
       "千棘盔：水系血脉、{感染病、盐水浴、涌泉、腐化}" 的全部技能
     * 说明：游戏阵容码备注不显示形态名（只显示 "千棘盔"），但 baseConfId=3332
       唯一对应 "本来的样子" 形态（磨损的样子/首领的样子均为不同 baseConfId）

事务安全：
- 全部修改在单事务中执行（BEGIN/COMMIT），异常自动 ROLLBACK
- 跳过已正确的映射（避免无谓写入，与 codereview.md 4.2 一致）

使用方式：
    python tools/fix_lineup_mappings_v2.py
"""
from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'


# (game_skill_id, expected_skill_name, expected_skill_uid, fix_type)
# fix_type: 'UPDATE'（已存在错误映射，需更新）/ 'INSERT'（缺失映射，新增）
SKILL_MAP_FIXES = [
    (7110260, '增程电池', 'e419046690854532', 'UPDATE'),
    (7070290, '过山车', 'd7157449124e23fa', 'UPDATE'),
    (7130330, '振翅', 'f5e312374dbfa455', 'UPDATE'),
    (7150360, '试飞', 'e03e7d2fac5db09a', 'INSERT'),
]


# (game_base_conf_id, expected_pet_name, expected_form_name, expected_form_uid)
PET_MAP_FIXES = [
    (3332, '千棘盔', '本来的样子', '8e4f3f11603f3c38'),
]


def query_current_skill_mapping(conn: sqlite3.Connection, game_skill_id: int):
    """查询当前技能映射，返回 (local_skill_uid, skill_name)。"""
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


def query_current_pet_mapping(conn: sqlite3.Connection, game_base_conf_id: int):
    """查询当前精灵映射，返回 (local_pet_form_uid, pet_name, form_name)。"""
    cur = conn.cursor()
    cur.execute(
        'SELECT g.local_pet_form_uid, pf.pet_name, pf.form_name '
        'FROM game_pet_id_maps g '
        'LEFT JOIN pet_forms pf ON pf.form_uid = g.local_pet_form_uid '
        'WHERE g.game_base_conf_id = ?',
        (game_base_conf_id,),
    )
    row = cur.fetchone()
    return (row[0], row[1], row[2]) if row else (None, None, None)


def main() -> int:
    print(f'数据库路径: {DB_PATH}')
    if not DB_PATH.exists():
        print(f'❌ 数据库文件不存在: {DB_PATH}', file=sys.stderr)
        return 1

    conn = sqlite3.connect(DB_PATH)
    conn.execute('BEGIN')

    skill_updated = 0
    skill_inserted = 0
    skill_skipped = 0
    pet_updated = 0
    pet_skipped = 0

    try:
        print('\n=== 1. 修复 game_skill_id_maps ===')
        for game_skill_id, expected_name, expected_uid, fix_type in SKILL_MAP_FIXES:
            old_uid, old_name = query_current_skill_mapping(conn, game_skill_id)

            # 已正确映射则跳过（幂等性，避免重复写入）
            if old_uid == expected_uid:
                print(f'  ✅ SKIP {game_skill_id}: 已映射到 {old_name} (uid={old_uid})')
                skill_skipped += 1
                continue

            if fix_type == 'UPDATE':
                if old_uid is None:
                    # 原计划 UPDATE 但当前无映射 → 改用 INSERT OR IGNORE 兜底
                    print(f'  ⚠️  {game_skill_id}: 原计划 UPDATE 但当前无映射，改用 INSERT OR IGNORE')
                    conn.execute(
                        'INSERT OR IGNORE INTO game_skill_id_maps '
                        '(game_skill_id, local_skill_uid) VALUES (?, ?)',
                        (game_skill_id, expected_uid),
                    )
                    skill_inserted += 1
                else:
                    print(f'  🔧 UPDATE {game_skill_id}: {old_name}(uid={old_uid}) → '
                          f'{expected_name}(uid={expected_uid})')
                    conn.execute(
                        'UPDATE game_skill_id_maps SET local_skill_uid = ? '
                        'WHERE game_skill_id = ?',
                        (expected_uid, game_skill_id),
                    )
                    skill_updated += 1
            else:  # INSERT
                if old_uid is not None:
                    # 已有错误映射 → 改用 UPDATE
                    print(f'  ⚠️  {game_skill_id}: 原计划 INSERT 但当前已有映射 '
                          f'{old_name}(uid={old_uid})，改用 UPDATE')
                    conn.execute(
                        'UPDATE game_skill_id_maps SET local_skill_uid = ? '
                        'WHERE game_skill_id = ?',
                        (expected_uid, game_skill_id),
                    )
                    skill_updated += 1
                else:
                    print(f'  ➕ INSERT {game_skill_id}: → '
                          f'{expected_name}(uid={expected_uid})')
                    conn.execute(
                        'INSERT OR IGNORE INTO game_skill_id_maps '
                        '(game_skill_id, local_skill_uid) VALUES (?, ?)',
                        (game_skill_id, expected_uid),
                    )
                    skill_inserted += 1

        print('\n=== 2. 修复 game_pet_id_maps ===')
        for game_base_conf_id, expected_pet_name, expected_form_name, expected_uid in PET_MAP_FIXES:
            old_uid, old_pet_name, old_form_name = query_current_pet_mapping(conn, game_base_conf_id)

            if old_uid == expected_uid:
                print(f'  ✅ SKIP {game_base_conf_id}: 已映射到 '
                      f'{old_pet_name}/{old_form_name} (uid={old_uid})')
                pet_skipped += 1
                continue

            if old_uid is None:
                print(f'  ➕ INSERT {game_base_conf_id}: → '
                      f'{expected_pet_name}/{expected_form_name} (uid={expected_uid})')
            else:
                print(f'  🔧 UPDATE {game_base_conf_id}: '
                      f'{old_pet_name}/{old_form_name}(uid={old_uid}) → '
                      f'{expected_pet_name}/{expected_form_name}(uid={expected_uid})')

            # INSERT OR REPLACE 兼容新增 + 更新两种场景
            conn.execute(
                'INSERT OR REPLACE INTO game_pet_id_maps '
                '(game_base_conf_id, local_pet_form_uid) VALUES (?, ?)',
                (game_base_conf_id, expected_uid),
            )
            pet_updated += 1

        conn.commit()
        print('\n=== 事务已提交 ===')
        print(f'技能映射: 更新 {skill_updated} 条, 新增 {skill_inserted} 条, '
              f'跳过 {skill_skipped} 条')
        print(f'精灵映射: 更新/新增 {pet_updated} 条, 跳过 {pet_skipped} 条')
        return 0

    except Exception as e:
        conn.rollback()
        print(f'\n❌ 异常回滚: {e}', file=sys.stderr)
        return 2
    finally:
        conn.close()


if __name__ == '__main__':
    sys.exit(main())
