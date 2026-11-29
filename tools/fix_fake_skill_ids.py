# -*- coding: utf-8 -*-
"""迁移 7999xxx 假技能 id 到 SKILL_CONF 真 id（仅无冲突项）。

- 冲突判定：目标 id 已被本地另一行占用 -> 跳过并登记（重排会改变学习面，须人工确认）
- 只改 skills.game_skill_id，不改 skill_uid（pet_form_skills 引用不受影响）
- 90000xx 等 SKILL_CONF 不存在的技能 = Bwiki 自造，保留

用法：python tools/fix_fake_skill_ids.py [--execute]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import time

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEV = os.path.join(PROJ, '.dev_data', 'loy_showdown.sqlite')
SKILL_CONF = r'D:\pak_unpack_test\parsed_1112\NRC\Content\ScriptC\Data\Bin\BinDataCompressed\SKILL_CONF.json'
BK = os.path.join(PROJ, 'tools', 'backups')
REPORT = os.path.join(PROJ, 'tools', '_audit_out', 'skill_id_fix_report.md')


def norm(s):
    return re.sub(r'\s', '', s or '')


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--execute', action='store_true')
    args = ap.parse_args()

    conf = json.load(open(SKILL_CONF, encoding='utf-8'))['RocoDataRows']
    conf_ids = {int(k) for k in conf}
    by_name = {}
    for k, v in conf.items():
        by_name.setdefault(norm(v.get('name')), []).append(int(k))

    db = sqlite3.connect(DEV)
    local = {r[0]: (r[1], r[2]) for r in db.execute('select game_skill_id,name,type from skills')}
    fake = [g for g in local if g not in conf_ids]

    plan, skip_collide, amb, nohit = [], [], [], []
    for g in sorted(fake):
        hits = by_name.get(norm(local[g][0]), [])
        if len(hits) == 1:
            t = hits[0]
            if t in local:
                skip_collide.append((g, local[g][0], t, local[t][0]))
            else:
                plan.append((g, t, local[g][0]))
        elif len(hits) > 1:
            amb.append((g, local[g][0], hits))
        else:
            nohit.append((g, local[g][0]))

    print(f'fake {len(fake)} | migrate {len(plan)} | collide {len(skip_collide)} | ambiguous {len(amb)} | no-hit {len(nohit)}')

    if args.execute and plan:
        os.makedirs(BK, exist_ok=True)
        bak = os.path.join(BK, f'loy_showdown.sqlite.{time.strftime("%Y%m%d_%H%M%S")}.bak')
        dst = sqlite3.connect(bak)
        with dst:
            db.backup(dst)
        dst.close()
        print('backup ->', bak)
        with db:
            for old, new, _ in plan:
                db.execute('update skills set game_skill_id=? where game_skill_id=?', (new, old))
        print('migrated', len(plan))

    remaining = [r[0] for r in db.execute('select game_skill_id from skills') if r[0] not in conf_ids]
    print('remaining non-conf skill ids:', len(remaining))
    db.close()

    os.makedirs(os.path.dirname(REPORT), exist_ok=True)
    lines = ['# 假技能 id 修复报告', '',
             f'- 假 id 总数：{len(fake)}',
             f'- 可迁移（无冲突）：{len(plan)}',
             f'- 目标被占用（跳过）：{len(skip_collide)}',
             f'- 名字多义（跳过）：{len(amb)}',
             f'- SKILL_CONF 无对应（Bwiki 保留）：{len(nohit)}', '']
    for title, rows, cols in [
        ('目标被占用（需人工确认）', skip_collide, '| 假 id | 名字 | 目标 id | 目标现有名字 |'),
        ('名字多义', amb, '| 假 id | 名字 | 候选 |'),
        ('SKILL_CONF 无对应（Bwiki）', nohit, '| id | 名字 |'),
    ]:
        if not rows:
            continue
        lines += ['', f'## {title}（{len(rows)}）', '', cols, '|---' * (cols.count('|') - 1) + '|']
        for r in rows:
            lines.append('| ' + ' | '.join(str(x) for x in r) + ' |')
    open(REPORT, 'w', encoding='utf-8', newline='\n').write('\n'.join(lines) + '\n')
    print('report ->', REPORT)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
