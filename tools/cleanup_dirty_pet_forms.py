"""清理 pet_forms 表中的异常记录。

异常记录（来自数据提取数据本身的字符污染）：

【DELETE 模式：有重复记录，删除异常版本保留正确版本】
1. pokedex_no=146 form_uid=185a587ebf1d8211 '权杖-V' (Latin V, 0x56)
   保留正确版本 form_uid=22e015abfcdac1d9 '权杖-Ⅴ' (Unicode Ⅴ, 0x2164)

2. pokedex_no=370 form_uid=393fc4c51b957172 '​​霹雳迪迪' (含 2 个零宽字符 \u200b)
   保留正确版本 form_uid=99e874713e1bf5ef '霹雳迪迪' (无零宽字符)

【UPDATE 模式：无重复记录，直接修正字符】
3. pokedex_no=286 form_uid=fb2ca7c2b90f60ef '圣剑-X' (Latin X, 0x58)
   修正为 '圣剑-Ⅹ' (Unicode Ⅹ, 0x2169)
   说明：数据提取数据 PETBASE_CONF[3546].name 原始数据即为 Latin X，
        与 '权杖-Ⅴ' 等精灵命名风格不一致，规范化为 Unicode 罗马数字 Ⅹ。
        无重复版本，直接 UPDATE pet_name 修正字符。

清理范围：
- pet_forms 表本体：DELETE 模式删除异常记录 / UPDATE 模式修正字符
- 关联表：DELETE 模式通过 form_uid 外键 ON DELETE CASCADE 自动级联删除
  （pet_form_manual_fields / game_pet_id_maps 等）
- UPDATE 模式保留 form_uid 和所有关联数据，仅修正 pet_name 字符

注意事项：
- DELETE 模式仅在确认正确版本存在时删除异常版本
- UPDATE 模式仅修正字符，不改变 form_uid 和关联关系
- 备份数据库后再执行
- 验证清理后无残留依赖
"""
import sqlite3
import shutil
from pathlib import Path
from datetime import datetime

PROJ = Path(r"d:\VScodeWorkspace\loy_showdown")
DB_PATH = PROJ / ".dev_data" / "loy_showdown.sqlite"
BACKUP_DIR = PROJ / "tools" / "backups"

# ══════════════════════════════════════════════════════════════
# DELETE 模式：有重复记录，删除异常版本保留正确版本
# ══════════════════════════════════════════════════════════════

# 待删除的异常记录（form_uid → 说明）
DIRTY_RECORDS = {
    '185a587ebf1d8211': {
        'pokedex_no': 146,
        'pet_name': '权杖-V',  # Latin V
        'reason': '拉丁字母 V 应为 Unicode 罗马数字 Ⅴ（与 form_uid=22e015ab 正确版本重复）',
        'keep_correct_uid': '22e015abfcdac1d9',
    },
    '393fc4c51b957172': {
        'pokedex_no': 370,
        'pet_name': '​​霹雳迪迪',  # 含零宽字符
        'reason': 'pet_name 含 2 个零宽字符 \\u200b（与 form_uid=99e87471 正确版本重复）',
        'keep_correct_uid': '99e874713e1bf5ef',
    },
}

# ══════════════════════════════════════════════════════════════
# UPDATE 模式：无重复记录，直接修正字符
# ══════════════════════════════════════════════════════════════

# 待修正字符的记录（form_uid → 修正后名称）
# 与 DELETE 模式的区别：这些记录没有对应的"正确版本"，需要直接 UPDATE。
# 使用 UPDATE 而非 DELETE+INSERT 是为了保留 form_uid 和所有关联数据
# （game_pet_id_maps / pet_form_manual_fields 等外键引用）。
UPDATE_RECORDS = {
    'fb2ca7c2b90f60ef': {
        'pokedex_no': 286,
        'old_pet_name': '圣剑-X',       # Latin X (0x58)
        'new_pet_name': '圣剑-Ⅹ',       # Unicode Ⅹ (U+2169)
        'reason': (
            '拉丁字母 X 应为 Unicode 罗马数字 Ⅹ（数据提取数据 PETBASE_CONF[3546].name '
            '原始数据即为 Latin X，与 "权杖-Ⅴ" 等精灵命名风格不一致）。'
            '无重复版本，直接 UPDATE pet_name 修正字符，保留 form_uid 和所有关联数据。'
        ),
    },
}


def main():
    print(f"DB: {DB_PATH}")
    if not DB_PATH.exists():
        print(f"[ERROR] DB 不存在")
        return

    # 备份
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    backup_path = BACKUP_DIR / f'loy_showdown_{timestamp}_cleanup_dirty.sqlite'
    shutil.copy2(DB_PATH, backup_path)
    print(f"[BACKUP] 已备份到: {backup_path}")

    conn = sqlite3.connect(str(DB_PATH))
    conn.execute('PRAGMA foreign_keys = ON')
    c = conn.cursor()

    # ── DELETE 模式：处理有重复记录的异常版本 ──
    print("\n" + "="*60)
    print("【DELETE 模式】处理有重复记录的异常版本")
    print("="*60)

    for dirty_uid, info in DIRTY_RECORDS.items():
        print(f"\n=== 处理 form_uid={dirty_uid} ({info['pet_name']!r}) ===")
        print(f"  原因: {info['reason']}")

        # 验证异常记录存在
        c.execute(
            "SELECT packet_form_id, pokedex_no, pet_name, form_name, form_type, game_pet_id "
            "FROM pet_forms WHERE form_uid = ?",
            (dirty_uid,)
        )
        dirty_row = c.fetchone()
        if not dirty_row:
            print(f"  [SKIP] 异常记录不存在（可能已清理）")
            continue
        print(f"  异常记录: pno={dirty_row[1]}, pet={dirty_row[2]!r}, form={dirty_row[3]!r}, game_pet_id={dirty_row[5]}")

        # 验证正确版本存在
        c.execute(
            "SELECT packet_form_id, pokedex_no, pet_name, form_name, form_type, game_pet_id "
            "FROM pet_forms WHERE form_uid = ?",
            (info['keep_correct_uid'],)
        )
        correct_row = c.fetchone()
        if not correct_row:
            print(f"  [ERROR] 正确版本 form_uid={info['keep_correct_uid']} 不存在，跳过清理")
            continue
        print(f"  正确版本: pno={correct_row[1]}, pet={correct_row[2]!r}, form={correct_row[3]!r}, game_pet_id={correct_row[5]}")

        # 如果异常记录有 game_pet_id 但正确版本没有，先迁移到正确版本
        if dirty_row[5] and not correct_row[5]:
            print(f"  [MIGRATE] 异常记录的 game_pet_id={dirty_row[5]} 迁移到正确版本")
            c.execute(
                "UPDATE pet_forms SET game_pet_id = ? WHERE form_uid = ?",
                (dirty_row[5], info['keep_correct_uid'])
            )

        # 检查依赖项
        c.execute(
            "SELECT COUNT(*) FROM game_pet_id_maps WHERE local_pet_form_uid = ?",
            (dirty_uid,)
        )
        dep_count = c.fetchone()[0]
        print(f"  [依赖] game_pet_id_maps 中引用此 form_uid 的记录: {dep_count}")

        # 删除异常记录（外键 ON DELETE CASCADE 自动清理关联表）
        c.execute("DELETE FROM pet_forms WHERE form_uid = ?", (dirty_uid,))
        deleted = c.rowcount
        print(f"  [DELETE] 已删除 {deleted} 条 pet_forms 记录")

    # ── UPDATE 模式：处理无重复记录的字符修正 ──
    print("\n" + "="*60)
    print("【UPDATE 模式】处理无重复记录的字符修正")
    print("="*60)

    for update_uid, info in UPDATE_RECORDS.items():
        print(f"\n=== 处理 form_uid={update_uid} ({info['old_pet_name']!r}) ===")
        print(f"  原因: {info['reason']}")

        # 验证记录存在且名称匹配预期
        c.execute(
            "SELECT packet_form_id, pokedex_no, pet_name, game_pet_id "
            "FROM pet_forms WHERE form_uid = ?",
            (update_uid,)
        )
        row = c.fetchone()
        if not row:
            print(f"  [SKIP] 记录不存在（可能已修正）")
            continue
        print(f"  当前记录: pno={row[1]}, pet={row[2]!r}, game_pet_id={row[3]}")

        # 验证当前名称确实是预期的旧名称（防止误修正）
        if row[2] != info['old_pet_name']:
            print(f"  [WARN] 当前名称 {row[2]!r} 与预期旧名称 {info['old_pet_name']!r} 不符，跳过")
            continue

        # 验证不存在同 pokedex_no + new_pet_name 的重复记录
        c.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE pokedex_no = ? AND pet_name = ? AND form_uid != ?",
            (info['pokedex_no'], info['new_pet_name'], update_uid)
        )
        dup_count = c.fetchone()[0]
        if dup_count > 0:
            print(f"  [ERROR] 已存在 pno={info['pokedex_no']} pet_name={info['new_pet_name']!r} 的记录，"
                  f"应改用 DELETE 模式，跳过 UPDATE")
            continue

        # 检查依赖项（UPDATE 不删除，仅记录日志）
        c.execute(
            "SELECT COUNT(*) FROM game_pet_id_maps WHERE local_pet_form_uid = ?",
            (update_uid,)
        )
        dep_count = c.fetchone()[0]
        print(f"  [依赖] game_pet_id_maps 中引用此 form_uid 的记录: {dep_count}（UPDATE 保留）")

        # 执行 UPDATE（仅修正 pet_name，保留 form_uid 和所有关联数据）
        c.execute(
            "UPDATE pet_forms SET pet_name = ? WHERE form_uid = ?",
            (info['new_pet_name'], update_uid)
        )
        updated = c.rowcount
        print(f"  [UPDATE] 已修正 {updated} 条记录: {info['old_pet_name']!r} → {info['new_pet_name']!r}")

    # 提交
    conn.commit()

    # 验证清理结果
    print("\n" + "="*60)
    print("【验证】清理结果")
    print("="*60)

    # DELETE 模式验证
    c.execute("""
        SELECT pokedex_no, pet_name, form_uid, game_pet_id
        FROM pet_forms WHERE pokedex_no IN (146, 370)
        ORDER BY pokedex_no
    """)
    print("\n  pno 146/370 (DELETE 模式) 剩余记录:")
    for r in c.fetchall():
        name_hex = [hex(ord(ch)) for ch in r[1]] if r[1] else []
        print(f"    pno={r[0]}, pet={r[1]!r}, hex={name_hex}, uid={r[2]}, game_pet_id={r[3]}")

    # UPDATE 模式验证
    c.execute("""
        SELECT pokedex_no, pet_name, form_uid, game_pet_id
        FROM pet_forms WHERE pokedex_no = 286 AND form_uid = 'fb2ca7c2b90f60ef'
    """)
    print("\n  pno 286 (UPDATE 模式) 修正后记录:")
    for r in c.fetchall():
        name_hex = [hex(ord(ch)) for ch in r[1]] if r[1] else []
        print(f"    pno={r[0]}, pet={r[1]!r}, hex={name_hex}, uid={r[2]}, game_pet_id={r[3]}")

    # 全局检查：含零宽字符的记录
    c.execute("""
        SELECT form_uid, pet_name FROM pet_forms
        WHERE pet_name LIKE '%\u200b%' OR pet_name LIKE '%\u200c%' OR pet_name LIKE '%\u200d%'
           OR pet_name LIKE '%\ufeff%'
    """)
    zw_rows = c.fetchall()
    print(f"\n  剩余含零宽字符的记录: {len(zw_rows)}")
    for r in zw_rows:
        print(f"    - uid={r[0]}, pet={r[1]!r}")

    # 全局检查：含 Latin 罗马数字的记录
    c.execute("""
        SELECT form_uid, pet_name FROM pet_forms
        WHERE pet_name LIKE '%-V%' OR pet_name LIKE '%-X%' OR pet_name LIKE '%-I%'
    """)
    latin_rows = c.fetchall()
    print(f"  剩余含 Latin 罗马数字的记录: {len(latin_rows)}")
    for r in latin_rows:
        print(f"    - uid={r[0]}, pet={r[1]!r}")

    conn.close()
    print(f"\n[完成] 清理完成。")


if __name__ == '__main__':
    main()

