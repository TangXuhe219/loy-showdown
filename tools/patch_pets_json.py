# -*- coding: utf-8 -*-
"""把 DB 里的 game_pet_id / sprite_url 补进 assets/seed_data/pets.json。

背景：export_db_to_packet_v37.py 自 schema 7.0 起不再输出聚合 pets.json，
但 Android/Web 运行时仍读 seed_data/pets.json（LineupRecognizerService / petCatalog）。
本脚本原地 patch 这两个字段，避免全量重生成带来的字段漂移。

用法：python tools/patch_pets_json.py [--execute]
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEV = os.path.join(PROJ, '.dev_data', 'loy_showdown.sqlite')
TARGETS = [
    os.path.join(PROJ, 'assets', 'seed_data', 'pets.json'),
    os.path.join(PROJ, 'dist_data_packages', '2.0.63', 'pets.json'),
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--execute', action='store_true')
    args = ap.parse_args()

    db = sqlite3.connect(DEV)
    meta = {r[0]: (r[1], r[2]) for r in db.execute('select form_uid, game_pet_id, sprite_url from pet_forms')}
    db.close()

    for path in TARGETS:
        if not os.path.exists(path):
            print(f'[skip] 不存在 {path}')
            continue
        data = json.load(open(path, encoding='utf-8'))
        changed = 0
        for pet in data.get('pets', []):
            for f in pet.get('forms', []):
                uid = f.get('form_uid')
                if uid not in meta:
                    continue
                gid, sprite = meta[uid]
                if f.get('game_base_conf_id') != gid:
                    f['game_base_conf_id'] = gid
                    changed += 1
                if sprite and f.get('sprite_url') != sprite:
                    f['sprite_url'] = sprite
        print(f'{os.path.basename(os.path.dirname(path))}/{os.path.basename(path)}: changed {changed}')
        if args.execute and changed:
            with open(path, 'w', encoding='utf-8', newline='\n') as fh:
                json.dump(data, fh, ensure_ascii=False, separators=(',', ':'))
            print('  written')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
