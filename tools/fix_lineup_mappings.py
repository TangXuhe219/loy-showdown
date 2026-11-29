"""修复阵容码映射表（阶段 1 数据清洗）。

依据：verify_lineup_complete.py 端到端交叉验证，确认 21 项映射错误。

修复范围：
- game_skill_id_maps 表：14 个 UPDATE（错误映射纠正）+ 2 个 INSERT OR IGNORE（缺失映射补充）
- game_pet_id_maps 表：1 个 INSERT OR REPLACE（3753 → 飞飞钥）

设计原则（用户确认 2026-07-31）：
- 阵容码备注是唯一真相源，本地映射必须服从
- 数据库写入必须在单事务中执行，异常自动回滚（遵循规则 4.2）
- 数据一致时跳过 UPDATE（避免无谓写入）
- 日志记录关键节点（开始/结束/处理行数/成功失败计数/总耗时）

执行效果：
- 17 项修复在单事务中提交
- 每项修复打印 before/after 状态，便于人工核对
- 失败时整体回滚，数据库保持原状

不修复项（千棘盔 baseConfId=3332）：
- 本地 pet_forms 表完全缺失此精灵，需通过 Bwiki 抓取后单独补全
- 见阶段 1.4 子任务（bwiki_fetch_qian_ji_kui.py）
"""
from __future__ import annotations
import sqlite3
import sys
import time
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'

# 17 项映射修复（与 verify_lineup_complete.py 输出一致）
SKILL_MAP_FIXES = [
    # (game_skill_id, expected_skill_name, expected_skill_uid, fix_type)
    # fix_type: 'UPDATE' 或 'INSERT'
    (7050260, '泡沫幻影', '2be9bb027940bc47', 'UPDATE'),
    (7050390, '涌泉', 'c419e46f4f418a69', 'UPDATE'),
    (7050410, '盐水浴', '95ff5ce94e06c7f3', 'UPDATE'),
    (7060220, '天光', '3d80ecb1612fb8c0', 'UPDATE'),
    (7060240, '放晴', '5a12ff8cf117ef96', 'UPDATE'),
    (7070070, '联动装置', '437e680648bfa916', 'UPDATE'),
    (7080270, '泥浆', 'ebf99a4bbbd482a1', 'UPDATE'),
    (7120110, '感染病', '37a4943880effe09', 'UPDATE'),
    (7120120, '毒孢子', '090890fc7c069188', 'UPDATE'),
    (7120220, '鸩毒', '806264409c35e824', 'UPDATE'),
    (7120230, '腐化', '6ee7527bce7a1163', 'UPDATE'),
    (7120240, '疫病吐息', '044d291993f6642d', 'UPDATE'),
    (7130320, '虫结阵', '6c0ce444292cf1e7', 'UPDATE'),
    (7150220, '回旋风暴', 'eff8a65bace5101f', 'UPDATE'),
    (7070270, '相位移动', '6bb98395627344a8', 'INSERT'),
    (7110260, '增程电池', 'e419046690854532', 'INSERT'),
]

PET_MAP_FIXES = [
    # (game_base_conf_id, expected_pet_name, expected_form_uid)
    (3753, '飞飞钥', 'bfdaefdd2625eb33'),
]

# Web 种子数据真相源（2026-09-21 新增）：PET_MAP_FIXES 的精灵映射同步投影到
# assets/seed_data/pets.json 的 form.game_base_conf_id——Web（pets.json 直读）与
# 各端导入器（据 game_base_conf_id 重建 game_pet_id_maps，见 export_db_to_packet_v37.py
# 导入器注释）都以种子为源，只修 sqlite 映射表会在库重建/种子再导出后回退。
# 同步动作幂等（已正确时跳过），种子文件缺失时告警不中断（跨仓检出场景）。
SEED_PETS_JSON = Path(__file__).resolve().parent.parent / 'assets' / 'seed_data' / 'pets.json'


def query_current_skill_mapping(conn, game_skill_id):
    """查询当前 game_skill_id_maps 中的映射（用于 before/after 对比）。"""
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


def query_current_pet_mapping(conn, game_base_conf_id):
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


def sync_seed_pets_json() -> int:
    """把 PET_MAP_FIXES 投影到 assets/seed_data/pets.json（Web 种子真相源）。

    返回失败项数；种子文件不存在时整体告警跳过（返回 0，不阻断 sqlite 修复结论）。
    """
    if not SEED_PETS_JSON.exists():
        print(f'⚠️ 种子文件不存在，跳过 Web 种子同步: {SEED_PETS_JSON}')
        return 0

    print()
    print('── 同步 assets/seed_data/pets.json ──────────────────────────')
    import json

    raw = SEED_PETS_JSON.read_text(encoding='utf-8')
    data = json.loads(raw)
    fail = 0
    for game_base_conf_id, expected_name, expected_uid in PET_MAP_FIXES:
        hit = 0
        for family in data.get('pets', []):
            for form in family.get('forms', []):
                if form.get('form_uid') == expected_uid:
                    hit += 1
                    if form.get('game_base_conf_id') == game_base_conf_id:
                        print(f'  ✅ 跳过(已正确): {expected_name} '
                              f'game_base_conf_id={game_base_conf_id}')
                        continue
                    form['game_base_conf_id'] = game_base_conf_id
                    print(f'  ✅ 同步: {expected_name} form.game_base_conf_id '
                          f'{form.get("game_base_conf_id")} → {game_base_conf_id}')
        if hit == 0:
            print(f'  ❌ 种子中未找到 form_uid={expected_uid}（{expected_name}）')
            fail += 1
        elif hit > 1:
            print(f'  ❌ form_uid={expected_uid} 命中 {hit} 个形态，拒绝写入（需人工核查）')
            fail += 1

    if fail == 0:
        # 保持紧凑 JSON（与生成产物格式一致），仅在有变更时写回
        SEED_PETS_JSON.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    return fail


def main() -> int:
    if not DB_PATH.exists():
        print(f'❌ 数据库不存在: {DB_PATH}', file=sys.stderr)
        return 1

    start_time = time.time()
    print(f'开始修复阵容码映射表（数据库: {DB_PATH.name}）')
    print(f'  技能映射修复: {len(SKILL_MAP_FIXES)} 项')
    print(f'  精灵映射修复: {len(PET_MAP_FIXES)} 项')
    print()

    conn = sqlite3.connect(DB_PATH)
    conn.execute('BEGIN')

    success_count = 0
    skip_count = 0
    fail_count = 0

    try:
        # 1. 修复 game_skill_id_maps
        print('── 修复 game_skill_id_maps ────────────────────────────────────')
        for game_skill_id, expected_name, expected_uid, fix_type in SKILL_MAP_FIXES:
            old_uid, old_name = query_current_skill_mapping(conn, game_skill_id)

            if old_uid == expected_uid:
                print(f'  ✅ 跳过(已正确): game_skill_id={game_skill_id} → '
                      f'{expected_name} (skill_uid={expected_uid})')
                skip_count += 1
                continue

            if fix_type == 'UPDATE':
                if old_uid is None:
                    # 映射表中无此 game_skill_id，改用 INSERT
                    conn.execute(
                        'INSERT OR IGNORE INTO game_skill_id_maps '
                        '(game_skill_id, local_skill_uid) VALUES (?, ?)',
                        (game_skill_id, expected_uid),
                    )
                    print(f'  ✅ 新增映射(原缺失): game_skill_id={game_skill_id} → '
                          f'{expected_name} (skill_uid={expected_uid})')
                else:
                    conn.execute(
                        'UPDATE game_skill_id_maps SET local_skill_uid = ? '
                        'WHERE game_skill_id = ?',
                        (expected_uid, game_skill_id),
                    )
                    print(f'  ✅ 纠正映射: game_skill_id={game_skill_id} '
                          f'"{old_name}"({old_uid}) → '
                          f'{expected_name}({expected_uid})')
            else:  # INSERT
                conn.execute(
                    'INSERT OR IGNORE INTO game_skill_id_maps '
                    '(game_skill_id, local_skill_uid) VALUES (?, ?)',
                    (game_skill_id, expected_uid),
                )
                print(f'  ✅ 新增映射: game_skill_id={game_skill_id} → '
                      f'{expected_name} (skill_uid={expected_uid})')

            success_count += 1

        # 2. 修复 game_pet_id_maps
        print()
        print('── 修复 game_pet_id_maps ────────────────────────────────────')
        for game_base_conf_id, expected_name, expected_uid in PET_MAP_FIXES:
            old_uid, old_name = query_current_pet_mapping(conn, game_base_conf_id)

            if old_uid == expected_uid:
                print(f'  ✅ 跳过(已正确): game_base_conf_id={game_base_conf_id} → '
                      f'{expected_name} (form_uid={expected_uid})')
                skip_count += 1
                continue

            conn.execute(
                'INSERT OR REPLACE INTO game_pet_id_maps '
                '(game_base_conf_id, local_pet_form_uid) VALUES (?, ?)',
                (game_base_conf_id, expected_uid),
            )

            if old_uid is None:
                print(f'  ✅ 新增映射(原缺失): game_base_conf_id={game_base_conf_id} → '
                      f'{expected_name} (form_uid={expected_uid})')
            else:
                print(f'  ✅ 纠正映射: game_base_conf_id={game_base_conf_id} '
                      f'"{old_name}"({old_uid}) → '
                      f'{expected_name}({expected_uid})')

            success_count += 1

        # 2.5 回填 pet_forms.game_pet_id（源头字段：export_db_to_packet_v37.py
        #     导出 game_base_conf_id 的直接来源；飞飞钥为 Bwiki 独有精灵，
        #     BinData PETBASE_CONF 无对应条目，backfill_fk_v37.py 无法自动回填）
        print()
        print('── 回填 pet_forms.game_pet_id ────────────────────────────────')
        for game_base_conf_id, expected_name, expected_uid in PET_MAP_FIXES:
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
                print(f'  ✅ 跳过(已正确): {current_name} game_pet_id={current_id}')
                skip_count += 1
                continue
            conn.execute(
                'UPDATE pet_forms SET game_pet_id = ? WHERE form_uid = ?',
                (game_base_conf_id, expected_uid),
            )
            print(f'  ✅ 回填: {current_name} game_pet_id '
                  f'{current_id} → {game_base_conf_id}')
            success_count += 1

        # 提交事务
        conn.commit()
        print()
        print(f'✅ 事务已提交')

    except Exception as e:
        conn.rollback()
        fail_count = len(SKILL_MAP_FIXES) + len(PET_MAP_FIXES) - success_count - skip_count
        print()
        print(f'❌ 异常，事务已回滚: {e}', file=sys.stderr)
        conn.close()
        return 2

    conn.close()

    # 3. 同步精灵映射到 Web 种子数据（独立于 sqlite 事务：JSON 写入无事务语义，
    #    失败只告警不回滚已提交的库修复）
    seed_fail = sync_seed_pets_json()
    if seed_fail:
        fail_count += seed_fail

    elapsed = time.time() - start_time
    print()
    print(f'── 汇总 ────────────────────────────────────────────────────')
    print(f'  成功修复: {success_count} 项')
    print(f'  跳过(已正确): {skip_count} 项')
    print(f'  失败: {fail_count} 项')
    print(f'  总耗时: {elapsed:.2f}s')

    return 0 if fail_count == 0 else 3


if __name__ == '__main__':
    sys.exit(main())
