# -*- coding: utf-8 -*-
"""S5 进化链回填（pet_evolution_chain → pet_forms 三列）。

背景（2026-11-05）：S5 增量导入把每个进化阶段建成了独立 family（family_193~216），
`evolution_stage` 全为 1、`evolves_from_uid` 全为 NULL，导致图鉴进化链只剩单节点、
同链禁同队失效。`pet_evolution_chain` 内的链本身正确（如 小冥龙>冥古龙），
本脚本按链节点顺序回填 species 级 default 形态的三列。

口径：
  - 只改 `form_name='' AND form_type='default'` 的物种行（variant/leader 不参与，
    避免把「看守麦田的样子」这类同种变体误判成进化阶段）；
  - family_id 取该链首阶段形态的现值（不新造编号）；
  - evolution_stage = 链内序号（1-based）；
  - evolves_from_uid = 前一节点同名 default 形态的 form_uid（首节点为 NULL）。

用法：
    python tools/backfill_s5_evolution.py --dry-run
    python tools/backfill_s5_evolution.py --execute
"""
import argparse
import sqlite3
import sys
from collections import OrderedDict
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
PROJ = TOOLS.parent
DB = PROJ / '.dev_data' / 'loy_showdown.sqlite'

sys.path.insert(0, str(TOOLS))


def load_chains(cur):
    """form_uid → 去重后的节点名序列（按 branch/sort_order，保持首次出现顺序）。"""
    chains = {}
    for uid, nodes in cur.execute(
        'SELECT form_uid, node_name FROM pet_evolution_chain '
        'ORDER BY form_uid, branch, sort_order'
    ):
        seq = chains.setdefault(uid, [])
        if not seq or seq[-1] != nodes:
            seq.append(nodes)
    return chains


def build_plan(cur):
    """返回 [(form_uid, pet_name, old_family, family_id, stage, parent_uid, chain_names)]。

    仅 S5 新精灵（pokedex 469~492 的 species 级 default 形态）。分支家族（同一链里
    重复出现首阶段节点的多分支）不参与，避免把分支序号误当进化阶段。
    """
    forms = {}
    for row in cur.execute(
        "SELECT form_uid, pet_name, family_id, evolution_stage, evolves_from_uid, pokedex_no "
        "FROM pet_forms WHERE form_type='default' "
        "AND pokedex_no BETWEEN 469 AND 492"
    ):
        forms[row[1]] = row
    chains = load_chains(cur)
    plan = []
    seen_groups = set()
    for name, row in forms.items():
        seq = chains.get(row[0]) or []
        # 去重（同一链重复出现首阶段的多分支/重复段；S5 无真实分支）
        uniq = list(OrderedDict.fromkeys(n for n in seq if n))
        if len(uniq) <= 1 or name not in uniq:
            continue
        key = tuple(uniq)
        if key in seen_groups:
            continue
        seen_groups.add(key)
        if any(n not in forms for n in uniq):
            continue
        # 取链首形态的 family_id 作为全组家族
        family = forms[uniq[0]][2]
        parent = None
        for idx, node in enumerate(uniq, start=1):
            r = forms[node]
            plan.append((r[0], node, r[2], family, idx, parent, uniq))
            parent = r[0]
    return plan


def build_family_only(cur, plan):
    """同种变体（form_type=variant/leader 以外的非阶段形态）只归并 family_id。

    例：阿瓦鲨|variant|虎纹鲨的样子 属于阿瓦鲨家族，但不是独立进化阶段，
    保持 stage/parent 不变，仅把 family_id 归到链首家族。
    """
    family_by_pet = {p[1]: p[3] for p in plan}
    out = []
    for uid, pet, fam, stage, parent, pno in cur.execute(
        "SELECT form_uid, pet_name, family_id, evolution_stage, evolves_from_uid, pokedex_no "
        "FROM pet_forms WHERE pokedex_no BETWEEN 469 AND 492 AND form_type='variant'"
    ):
        want = family_by_pet.get(pet)
        if want and fam != want:
            out.append((uid, pet, fam, want))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true', help='预览（默认行为）')
    ap.add_argument('--execute', action='store_true')
    ap.add_argument('--db', default=str(DB))
    args = ap.parse_args()

    conn = sqlite3.connect(args.db)
    cur = conn.cursor()
    plan = build_plan(cur)
    family_only = build_family_only(cur, plan)
    changed = [
        p for p in plan
        if p[2] != p[3] or (p[4] > 1 and p[5] is not None)
    ]
    print(f'计划回填 {len(plan)} 个物种级形态；需变更 {len(changed)}')
    for uid, name, old_fam, fam, stage, parent, chain in plan:
        row = cur.execute(
            'SELECT family_id, evolution_stage, evolves_from_uid FROM pet_forms WHERE form_uid=?',
            (uid,)).fetchone()
        now = (row[0], row[1], row[2])
        want = (fam, stage, parent if stage > 1 else None)
        if now != want:
            print(f'  {name:8s} {now} → {want}  [{" > ".join(chain)}]')
    for uid, name, old_fam, fam in family_only:
        print(f'  {name:8s} (variant) family {old_fam} → {fam}（阶段/父链不变）')

    if not args.execute:
        print('\n[dry-run] 未写入')
        return

    # 备份（与既有回填脚本同口径）
    import backup_db
    backup_db.backup_db(args.db)
    cur.execute('BEGIN')
    try:
        for uid, name, old_fam, fam, stage, parent, chain in plan:
            cur.execute(
                'UPDATE pet_forms SET family_id=?, evolution_stage=?, evolves_from_uid=? '
                'WHERE form_uid=?',
                (fam, stage, parent if stage > 1 else None, uid))
        for uid, name, old_fam, fam in family_only:
            cur.execute('UPDATE pet_forms SET family_id=? WHERE form_uid=?', (fam, uid))
        cur.execute('COMMIT')
    except Exception:
        cur.execute('ROLLBACK')
        raise
    print(f'\n[execute] 已提交 {len(plan)} 行 + 变体归并 {len(family_only)} 行')


if __name__ == '__main__':
    main()
