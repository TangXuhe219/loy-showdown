#!/usr/bin/env python3
"""
回填 Bwiki-only 形态的技能池和进化链
===================================

用途：
  backfill_fk_v37.py 只能为有 petbase_id 的形态（pak 来源）回填数据。
  Bwiki-only 形态（leader/variant/部分 default）因无 petbase_id 匹配，
  其 evolves_from_uid 和 pet_form_skills 仍为空。

  本脚本通过「同 pokedex_no 继承」策略补充：
  1. 技能池：从同 pokedex_no 的有技能形态复制 pet_form_skills 关联
  2. 进化链：从同 pokedex_no 的有 evolves_from_uid 形态推导

  策略原理：Bwiki-only 形态（如 leader 形态、异色形态）与基础形态
  属于同一精灵，共享技能池和进化链关系是合理的。

安全保证：
  - 单事务执行，异常自动 ROLLBACK
  - 仅 INSERT pet_form_skills 和 UPDATE evolves_from_uid，不修改其他字段
  - 使用 INSERT OR IGNORE 避免重复插入
  - 修改前输出统计

运行：python tools/fix_bwiki_only_forms.py [--dry-run]
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / ".dev_data" / "loy_showdown.sqlite"


def main():
    parser = argparse.ArgumentParser(description='回填 Bwiki-only 形态的技能池和进化链')
    parser.add_argument('--db', type=Path, default=DB_PATH, help='SQLite DB 路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览，不实际修改')
    args = parser.parse_args()

    print(f"DB: {args.db}")
    print(f"模式: {'dry-run（预览）' if args.dry_run else '实际修改'}")

    if not args.db.exists():
        print(f"ERROR: DB 不存在: {args.db}")
        sys.exit(1)

    conn = sqlite3.connect(str(args.db))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = OFF")

    # ══════════════════════════════════════════════════════════════
    # 1. 收集无技能池的形态
    # ══════════════════════════════════════════════════════════════
    print("\n" + "=" * 60)
    print("1. 收集无技能池的形态")
    print("=" * 60)

    cur = conn.execute("""
        SELECT pf.form_uid, pf.pokedex_no, pf.pet_name, pf.form_name,
               pf.form_type, pf.evolution_stage, pf.evolves_from_uid
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1
          AND pf.form_uid NOT IN (
              SELECT DISTINCT pet_form_uid FROM pet_form_skills
              WHERE pet_form_uid IS NOT NULL
          )
        ORDER BY pf.pokedex_no
    """)
    forms_without_skills = cur.fetchall()
    print(f"  无技能池形态: {len(forms_without_skills)} 条")

    # 按 form_type 统计
    by_type = {}
    for r in forms_without_skills:
        ft = r['form_type']
        by_type[ft] = by_type.get(ft, 0) + 1
    for ft, cnt in sorted(by_type.items()):
        print(f"    form_type={ft}: {cnt} 条")

    # ══════════════════════════════════════════════════════════════
    # 2. 为无技能池形态复制同 pokedex_no 的技能
    # ══════════════════════════════════════════════════════════════
    print("\n" + "=" * 60)
    print("2. 复制技能池（同 pokedex_no 继承）")
    print("=" * 60)

    skills_copied = 0
    forms_fixed_skills = 0
    forms_no_source = 0

    # 构建 pokedex_no → 有技能的 form_uid 列表
    cur = conn.execute("""
        SELECT DISTINCT pfs.pet_form_uid, pf.pokedex_no
        FROM pet_form_skills pfs
        INNER JOIN pet_forms pf ON pfs.pet_form_uid = pf.form_uid
    """)
    pno_to_forms_with_skills: dict[int, list[str]] = {}
    for r in cur.fetchall():
        pno = r['pokedex_no']
        if pno not in pno_to_forms_with_skills:
            pno_to_forms_with_skills[pno] = []
        pno_to_forms_with_skills[pno].append(r['pet_form_uid'])

    print(f"  有技能池的 pokedex_no 数: {len(pno_to_forms_with_skills)}")

    if not args.dry_run:
        conn.execute("BEGIN")

    for form in forms_without_skills:
        pno = form['pokedex_no']
        form_uid = form['form_uid']
        form_name = form['form_name']
        form_type = form['form_type']

        # 查找同 pokedex_no 的有技能的形态
        source_forms = pno_to_forms_with_skills.get(pno, [])
        if not source_forms:
            forms_no_source += 1
            continue

        # 选择最佳源形态：
        # - leader → 优先 default，其次 variant
        # - variant → 优先 default，其次 leader
        # - default → 优先 default（其他），其次 variant
        best_source = None
        if form_type == 'leader':
            # leader 优先选 default
            for sf_uid in source_forms:
                if sf_uid == form_uid:
                    continue
                sf_row = conn.execute(
                    "SELECT form_type FROM pet_forms WHERE form_uid = ?",
                    (sf_uid,)
                ).fetchone()
                if sf_row and sf_row['form_type'] == 'default':
                    best_source = sf_uid
                    break
            if not best_source and len(source_forms) > 0:
                best_source = source_forms[0] if source_forms[0] != form_uid else (
                    source_forms[1] if len(source_forms) > 1 else None
                )
        else:
            # default/variant 优先选 default（非自身）
            for sf_uid in source_forms:
                if sf_uid == form_uid:
                    continue
                sf_row = conn.execute(
                    "SELECT form_type FROM pet_forms WHERE form_uid = ?",
                    (sf_uid,)
                ).fetchone()
                if sf_row and sf_row['form_type'] == 'default':
                    best_source = sf_uid
                    break
            if not best_source and len(source_forms) > 0:
                best_source = source_forms[0] if source_forms[0] != form_uid else (
                    source_forms[1] if len(source_forms) > 1 else None
                )

        if not best_source:
            forms_no_source += 1
            continue

        # 复制技能关联
        if not args.dry_run:
            cur = conn.execute("""
                INSERT OR IGNORE INTO pet_form_skills (pet_form_uid, skill_uid, learn_method, learn_level)
                SELECT ?, skill_uid, learn_method, learn_level
                FROM pet_form_skills
                WHERE pet_form_uid = ?
            """, (form_uid, best_source))
            skills_copied += cur.rowcount
        else:
            # dry-run 统计
            cur = conn.execute("""
                SELECT COUNT(*) as cnt FROM pet_form_skills WHERE pet_form_uid = ?
            """, (best_source,))
            skills_copied += cur.fetchone()['cnt']

        forms_fixed_skills += 1

    print(f"  将复制技能池的形态: {forms_fixed_skills} 条")
    print(f"  无源形态（同 pokedex_no 无有技能形态）: {forms_no_source} 条")
    print(f"  将插入 pet_form_skills 记录: {skills_copied} 条")

    # ══════════════════════════════════════════════════════════════
    # 3. 回填 evolves_from_uid（同 pokedex_no 继承）
    # ══════════════════════════════════════════════════════════════
    print("\n" + "=" * 60)
    print("3. 回填 evolves_from_uid（同 pokedex_no 继承）")
    print("=" * 60)

    # 收集 stage > 1 但 evolves_from_uid 为 NULL 的形态
    cur = conn.execute("""
        SELECT pf.form_uid, pf.pokedex_no, pf.pet_name, pf.form_name,
               pf.form_type, pf.evolution_stage
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1
          AND pf.evolution_stage > 1
          AND pf.evolves_from_uid IS NULL
        ORDER BY pf.pokedex_no
    """)
    forms_without_evo = cur.fetchall()
    print(f"  stage > 1 但 evolves_from_uid 为 NULL: {len(forms_without_evo)} 条")

    # 构建 (pokedex_no, stage) → evolves_from_uid 映射
    cur = conn.execute("""
        SELECT pokedex_no, evolution_stage, evolves_from_uid, form_type
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1 AND evolves_from_uid IS NOT NULL
    """)
    # pno → list of (stage, evolves_from_uid, form_type)
    pno_evo_map: dict[int, list[tuple]] = {}
    for r in cur.fetchall():
        pno = r['pokedex_no']
        if pno not in pno_evo_map:
            pno_evo_map[pno] = []
        pno_evo_map[pno].append((r['evolution_stage'], r['evolves_from_uid'], r['form_type']))

    evo_fixed = 0
    evo_no_source = 0

    for form in forms_without_evo:
        pno = form['pokedex_no']
        stage = form['evolution_stage']
        form_type = form['form_type']
        form_uid = form['form_uid']

        evo_sources = pno_evo_map.get(pno, [])
        if not evo_sources:
            evo_no_source += 1
            continue

        # 找同 pokedex_no 同 stage 的 evolves_from_uid
        best_evo = None
        for src_stage, src_evo, src_type in evo_sources:
            if src_stage == stage and src_evo:
                best_evo = src_evo
                break

        # 如果没找到同 stage，找任意有 evolves_from_uid 的
        if not best_evo:
            for src_stage, src_evo, src_type in evo_sources:
                if src_evo:
                    best_evo = src_evo
                    break

        if best_evo:
            if not args.dry_run:
                conn.execute("""
                    UPDATE pet_forms SET evolves_from_uid = ?
                    WHERE form_uid = ? AND evolves_from_uid IS NULL
                """, (best_evo, form_uid))
            evo_fixed += 1
        else:
            evo_no_source += 1

    print(f"  将回填 evolves_from_uid: {evo_fixed} 条")
    print(f"  无源（同 pokedex_no 无 evolves_from_uid）: {evo_no_source} 条")

    # ══════════════════════════════════════════════════════════════
    # 4. leader 形态 evolves_from_uid 特殊处理
    # ══════════════════════════════════════════════════════════════
    print("\n" + "=" * 60)
    print("4. leader 形态 evolves_from_uid 特殊处理")
    print("=" * 60)

    # leader 形态的 evolves_from_uid 应指向同 pokedex_no 的最高级 default/variant 形态
    cur = conn.execute("""
        SELECT pf.form_uid, pf.pokedex_no, pf.pet_name, pf.form_name,
               pf.evolution_stage
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1 AND pf.form_type = 'leader'
          AND pf.evolves_from_uid IS NULL
        ORDER BY pf.pokedex_no
    """)
    leader_without_evo = cur.fetchall()
    print(f"  leader 形态 evolves_from_uid 为 NULL: {len(leader_without_evo)} 条")

    leader_fixed = 0
    for form in leader_without_evo:
        pno = form['pokedex_no']
        form_uid = form['form_uid']

        # 找同 pokedex_no 的最高级 default/variant 形态
        cur = conn.execute("""
            SELECT pf.form_uid, pf.evolution_stage, pf.form_type
            FROM pet_forms pf
            INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
            WHERE mo.is_used = 1
              AND pf.pokedex_no = ?
              AND pf.form_type IN ('default', 'variant')
              AND pf.form_uid != ?
            ORDER BY pf.evolution_stage DESC
            LIMIT 1
        """, (pno, form_uid))
        source = cur.fetchone()
        if source:
            if not args.dry_run:
                conn.execute("""
                    UPDATE pet_forms SET evolves_from_uid = ?
                    WHERE form_uid = ? AND evolves_from_uid IS NULL
                """, (source['form_uid'], form_uid))
            leader_fixed += 1

    print(f"  将回填 leader evolves_from_uid: {leader_fixed} 条")

    # ══════════════════════════════════════════════════════════════
    # 5. 提交事务 + 验证
    # ══════════════════════════════════════════════════════════════
    if not args.dry_run:
        try:
            conn.commit()
            print("\n  ✓ 事务已提交")
        except Exception as e:
            conn.rollback()
            print(f"\n  ✗ 事务失败，已回滚: {e}")
            conn.close()
            sys.exit(1)

    # 验证
    print("\n" + "=" * 60)
    print("修改后验证")
    print("=" * 60)

    cur = conn.execute("""
        SELECT
            COUNT(*) as total,
            SUM(CASE WHEN evolves_from_uid IS NOT NULL THEN 1 ELSE 0 END) as has_evo
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1 AND pf.evolution_stage > 1
    """)
    r = cur.fetchone()
    print(f"  stage > 1 形态: {r['total']}")
    print(f"  evolves_from_uid 非空: {r['has_evo']}")
    print(f"  evolves_from_uid NULL: {r['total'] - r['has_evo']}")

    cur = conn.execute("""
        SELECT COUNT(DISTINCT pet_form_uid) as cnt
        FROM pet_form_skills
    """)
    forms_with_skills = cur.fetchone()['cnt']

    cur = conn.execute("""
        SELECT COUNT(*) as total
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        WHERE mo.is_used = 1
    """)
    total_forms = cur.fetchone()['total']
    print(f"\n  总形态: {total_forms}")
    print(f"  有技能池形态: {forms_with_skills}")
    print(f"  无技能池形态: {total_forms - forms_with_skills}")

    conn.close()
    print("\n完成。")


if __name__ == '__main__':
    main()
