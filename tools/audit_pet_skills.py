# -*- coding: utf-8 -*-
"""对比 LEVEL_SKILL_CONF 与本地 pet_form_skills（只读，不改数据）。"""
from __future__ import annotations

import json
import os
import sqlite3
from collections import defaultdict

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEV = os.path.join(PROJ, '.dev_data', 'loy_showdown.sqlite')
BIN = r'D:\pak_unpack_test\parsed_1112\NRC\Content\ScriptC\Data\Bin\BinDataCompressed'


def load(name):
    return json.load(open(os.path.join(BIN, name + '.json'), encoding='utf-8'))['RocoDataRows']


lv = load('LEVEL_SKILL_CONF')
db = sqlite3.connect(DEV)

# local skill id -> uid
uid_of = {r[0]: r[1] for r in db.execute('select game_skill_id, skill_uid from skills')}
# local form uid -> skills
local = defaultdict(set)
for fu, su in db.execute('select pet_form_uid, skill_uid from pet_form_skills'):
    local[fu].add(su)
uid2id = {v: k for k, v in uid_of.items()}

rows = db.execute(
    'select i.form_uid, i.pet_name, i.form_name, i.pak_id from pet_form_identity i where i.pak_id is not null'
).fetchall()
print('forms with pak_id', len(rows))

same = local_more = pak_more = no_pak = unmapped_skill = 0
samples = []
for fu, pn, fn, pid in rows:
    entry = lv.get(str(pid))
    if not entry:
        no_pak += 1
        continue
    pak_ids = set()
    for x in entry.get('level') or []:
        pak_ids.add(int(x.get('param')))
    for x in entry.get('machine_skill_group') or []:
        pak_ids.add(int(x.get('machine_skill_id')))
    pak_uids = {uid_of[i] for i in pak_ids if i in uid_of}
    miss_ids = [i for i in pak_ids if i not in uid_of]
    unmapped_skill += len(miss_ids)
    cur = local.get(fu, set())
    if cur == pak_uids:
        same += 1
    elif cur > pak_uids:
        local_more += 1
        if len(samples) < 8:
            samples.append((pn, fn, 'local_more', len(cur), len(pak_uids)))
    else:
        pak_more += 1
        if len(samples) < 8:
            samples.append((pn, fn, 'pak_more', len(cur), len(pak_uids)))
print(f'same {same} | local_more {local_more} | pak_more {pak_more} | pak_has_no_skill_conf {no_pak}')
print('pak skill ids missing from local skills (occurrences):', unmapped_skill)
print('samples:', samples)
