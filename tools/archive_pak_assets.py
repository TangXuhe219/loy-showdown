# -*- coding: utf-8 -*-
"""按版本归档 pak 数据提取资源与数据（含本地未引用项）。

用法：
    python tools/archive_pak_assets.py [--src DIR] [--dst DIR] [--skip-hash]

产物：
    <dst>/<version>/manifest.json      全量清单（类别/文件/大小/sha256）
    <dst>/<version>/icons/...          立绘与头像 PNG（Pet1024/Pet256/HeadIcon/BigHeadIcon256/Item190/BuffIcon）
    <dst>/<version>/atlas/...          BattleUI 图集
    <dst>/<version>/appearance/...     外观图标
    <dst>/<version>/config/*.json      配置表 JSON
    <dst>/<version>/schema/*.non       表 schema
    <dst>/<version>/pb/*.luac          协议 Lua 字节码
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import time

DEFAULT_SRC = r'D:\pak_unpack_test\parsed_1112'
DEFAULT_DST = r'D:\pak_assets'
VERSION = '1.112.0.136'
SYS = ('NRC', 'Content', 'NewRoco', 'Modules', 'System')
SCRIPTC = ('NRC', 'Content', 'ScriptC')

GROUPS = [
    ('icons/Pet1024', (*SYS, 'Common', 'Icon', 'Pet1024')),
    ('icons/Pet256', (*SYS, 'Common', 'Icon', 'Pet256')),
    ('icons/HeadIcon', (*SYS, 'Common', 'Icon', 'HeadIcon')),
    ('icons/BigHeadIcon256', (*SYS, 'Common', 'Icon', 'BigHeadIcon256')),
    ('icons/Item190', (*SYS, 'Common', 'Icon', 'Item190')),
    ('icons/BuffIcon', (*SYS, 'Common', 'Icon', 'BuffIcon')),
    ('atlas/BattleUI', (*SYS, 'BattleUI', 'Raw', 'Atlas')),
    ('appearance/Icon', (*SYS, 'Appearance', 'Raw', 'Icon')),
    ('config', (*SCRIPTC, 'Data', 'Bin', 'BinDataCompressed')),
    ('schema', (*SCRIPTC, 'Data', 'Bin', 'BinConf')),
    ('pb', (*SCRIPTC, 'Data', 'PB')),
]


def sha256(path: str, buf: int = 1 << 20) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while chunk := f.read(buf):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', default=DEFAULT_SRC)
    ap.add_argument('--dst', default=DEFAULT_DST)
    ap.add_argument('--skip-hash', action='store_true')
    args = ap.parse_args()

    root = os.path.join(args.dst, VERSION)
    os.makedirs(root, exist_ok=True)
    manifest = {'version': VERSION, 'source': args.src, 'archived_at': time.strftime('%Y-%m-%dT%H:%M:%S'),
                'groups': {}}
    total_files = total_bytes = 0

    for name, rel in GROUPS:
        src = os.path.join(args.src, *rel)
        if not os.path.isdir(src):
            print(f'[skip] {name}: 源目录不存在 {src}')
            continue
        dst = os.path.join(root, *name.split('/'))
        os.makedirs(dst, exist_ok=True)
        entries = []
        for dp, _, fn in os.walk(src):
            for f in fn:
                sp = os.path.join(dp, f)
                relp = os.path.relpath(sp, src)
                tp = os.path.join(dst, relp)
                os.makedirs(os.path.dirname(tp), exist_ok=True)
                if not os.path.exists(tp) or os.path.getsize(tp) != os.path.getsize(sp):
                    shutil.copy2(sp, tp)
                size = os.path.getsize(tp)
                entries.append({'path': relp.replace(os.sep, '/'), 'size': size,
                                'sha256': '' if args.skip_hash else sha256(tp)})
                total_files += 1
                total_bytes += size
        manifest['groups'][name] = {'files': len(entries), 'bytes': sum(e['size'] for e in entries),
                                    'entries': entries}
        print(f'[ok] {name}: {len(entries)} files')

    manifest['total_files'] = total_files
    manifest['total_bytes'] = total_bytes
    mp = os.path.join(root, 'manifest.json')
    with open(mp, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
    print(f'manifest -> {mp}')
    print(f'total {total_files} files, {total_bytes / 1e9:.2f} GB')
    return 0


if __name__ == '__main__':
    sys.exit(main())
