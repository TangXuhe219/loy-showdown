# -*- coding: utf-8 -*-
"""把 pet_form_identity 的 pak 映射写回 pet_forms.game_pet_id 并重建 game_pet_id_maps。

- 只写 status in (OK, MISSING_RESOLVED, CONFLICT, NAME_ONLY) 的行
- OK 行值不变（相当于幂等校验）
- 写前备份 seed_rust.db 与 dev 库
- game_pet_id_maps 以 identity 为单一真相源重建（不保留历史脏行）

用法：python tools/apply_pak_identity.py [--dry-run]
"""
from __future__ import annotations

import argparse
import os
import sqlite3
import time

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEV = os.path.join(PROJ, '.dev_data', 'loy_showdown.sqlite')
SEED = os.path.join(PROJ, 'assets', 'seed_data', 'seed_rust.db')
BK = os.path.join(PROJ, 'tools', 'backups')
WRITE_STATUS = ('OK', 'MISSING_RESOLVED', 'CONFLICT', 'NAME_ONLY')


def backup(path: str) -> str:
    os.makedirs(BK, exist_ok=True)
    dst = os.path.join(BK, f'{os.path.basename(path)}.{time.strftime("%Y%m%d_%H%M%S")}.bak')
    src = sqlite3.connect(path)
    out = sqlite3.connect(dst)
    with out:
        src.backup(out)
    src.close()
    out.close()
    return dst


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    dev = sqlite3.connect(DEV)
    ident = dev.execute(
        'select form_uid, old_game_pet_id, pak_id, status from pet_form_identity'
    ).fetchall()
    plan = [(u, pid, st, old) for u, old, pid, st in ident if st in WRITE_STATUS and pid]

    # CONFLICT 守卫（2026-11-10）：six_stat 匹配会在「同名同图鉴号的多行 pak 副本」里挑到
    # 首领/变体行，把合法的基态 id 换成副本 id（例如 觅觅蝠 3321[legal] → 19000024[副本]）。
    # 只在**旧 id 是预埋占位（pak 行无图鉴号/缺行）且新 id 有图鉴号**时才改写；两边都合法
    # 一律保留旧值（L1-019：宁可缺口可见，不拿副本凑数）。
    pak_book = {pid: book for pid, book in dev.execute('select pak_id, book from pak_petbase')}

    def conflict_ok(old, new):
        new_book = pak_book.get(new)
        if new_book is None:
            return False
        return pak_book.get(old) is None

    kept, skipped = [], []
    for u, pid, st, old in plan:
        if st == 'CONFLICT' and old is not None and not conflict_ok(old, pid):
            skipped.append((u, old, pid))
            continue
        kept.append((u, pid, st, old))
    plan = kept
    if skipped:
        print(f'CONFLICT 保留旧值 {len(skipped)} 行（新旧双方都是合法 pak 行，换过去等于降级）:')
        for u, old, pid in skipped:
            print(f'  {u}: 保留 {old}（不换 {pid}）')

    changes = [(u, pid, old) for u, pid, st, old in plan if old != pid]
    print(f'plan {len(plan)} rows, actual changes {len(changes)}')
    for u, pid, old in changes[:10]:
        print(f'  {u}: {old} -> {pid}')
    if args.dry_run:
        return 0

    print('backup seed ->', backup(SEED))
    print('backup dev  ->', backup(DEV))

    for db in (DEV, SEED):
        conn = sqlite3.connect(db)
        with conn:
            conn.executemany(
                'update pet_forms set game_pet_id=? where form_uid=?',
                [(pid, u) for u, pid, st, old in plan],
            )
        n = conn.execute('select count(*) from pet_forms where game_pet_id is not null').fetchone()[0]
        print(f'{os.path.basename(db)}: mapped {n}/660')
        conn.close()

    # 重建 game_pet_id_maps（单一真相源 = pet_form_identity）
    legal = {r[0]: r[1] for r in dev.execute('select pak_id, legal from pak_petbase')}
    rows = [(pid, u, 1 if legal.get(pid) == 1 else 0) for u, pid, st, old in plan]
    with dev:
        dev.execute('delete from game_pet_id_maps')
        dev.executemany(
            'insert into game_pet_id_maps (game_base_conf_id, local_pet_form_uid, is_player_version) '
            'values (?,?,?)', rows)
    print('game_pet_id_maps rebuilt:', dev.execute('select count(*) from game_pet_id_maps').fetchone()[0])

    dup = dev.execute(
        'select game_base_conf_id,count(*) c from game_pet_id_maps group by 1 having c>1'
    ).fetchall()
    print('duplicate conf id:', dup)
    dev.close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
