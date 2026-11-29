# -*- coding: utf-8 -*-
"""把 pet_forms 里的远程 sprite_url 下载为本地 webp（Bwiki 前瞻形态）。

- 命名沿用本地规则：JL_{pet拼音}[_{形态拼音}].webp
- 下载失败不写库，逐条报告
- 写库前备份

用法：python tools/localize_remote_sprites.py [--execute]
"""
from __future__ import annotations

import argparse
import io
import os
import sqlite3
import time
import urllib.request

from PIL import Image

try:
    from pypinyin import lazy_pinyin
except ImportError:
    lazy_pinyin = None

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEV = os.path.join(PROJ, '.dev_data', 'loy_showdown.sqlite')
SEED = os.path.join(PROJ, 'assets', 'seed_data', 'seed_rust.db')
OUT = os.path.join(PROJ, 'assets', 'images', 'sprites', 'pets')
BK = os.path.join(PROJ, 'tools', 'backups')


def pinyin(s: str) -> str:
    if not s:
        return ''
    if lazy_pinyin is None:
        return ''
    return ''.join(lazy_pinyin(s)).replace(' ', '')


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--execute', action='store_true')
    args = ap.parse_args()
    if lazy_pinyin is None:
        print('缺 pypinyin，先 pip install pypinyin')
        return 2

    db = sqlite3.connect(DEV)
    rows = db.execute(
        "select form_uid,pet_name,form_name,sprite_url from pet_forms where sprite_url like 'http%'"
    ).fetchall()
    print('remote sprites', len(rows))

    plan, failed = [], []
    for uid, pn, fn, url in rows:
        base = pinyin(pn)
        form = pinyin(fn)
        if not base:
            failed.append((pn, fn, 'no pinyin'))
            continue
        stem = f'JL_{base}' + (f'_{form}' if form else '')
        dst_rel = f'images/sprites/pets/{stem}.webp'
        dst = os.path.join(PROJ, 'assets', *dst_rel.split('/'))
        if os.path.exists(dst) and os.path.getsize(dst) > 0:
            # 本地已有同名立绘：直接把引用改回本地，不重复下载
            plan.append((uid, pn, fn, '', dst_rel, dst))
            continue
        plan.append((uid, pn, fn, url, dst_rel, dst))

    if args.execute:
        os.makedirs(BK, exist_ok=True)
        bak = os.path.join(BK, f'loy_showdown.sqlite.{time.strftime("%Y%m%d_%H%M%S")}.bak')
        b = sqlite3.connect(bak)
        with b:
            db.backup(b)
        b.close()
        print('backup ->', bak)

    done = 0
    for uid, pn, fn, url, rel, dst in plan:
        action = 'repoint' if not url else 'download'
        print(f'  [{action}] {pn} {fn} -> {rel}')
        if not args.execute:
            continue
        if url:
            try:
                req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
                raw = urllib.request.urlopen(req, timeout=30).read()
                im = Image.open(io.BytesIO(raw)).convert('RGBA')
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                im.save(dst, 'WEBP', quality=95, method=6)
            except Exception as e:
                failed.append((pn, fn, f'{type(e).__name__}: {e}'))
                print('    FAIL', e)
                continue
        done += 1
        for path in (DEV, SEED):
            conn = sqlite3.connect(path)
            with conn:
                conn.execute('update pet_forms set sprite_url=? where form_uid=?', (rel, uid))
            conn.close()

    print(f'localized {done} / {len(plan)}; failed {len(failed)}')
    for f in failed:
        print('  FAILED', f)
    db.close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
