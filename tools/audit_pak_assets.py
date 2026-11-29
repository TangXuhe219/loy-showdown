# -*- coding: utf-8 -*-
"""盘点 1.112 数据提取资源与本地 assets 的差异（只读，不落盘）。"""
from __future__ import annotations

import os
from collections import Counter

PARSED = r'D:\pak_unpack_test\parsed_1112\NRC\Content\NewRoco\Modules\System'
PROJ = r'D:\VScodeWorkspace\loy_showdown\assets\images'

SRC = {
    '立绘 Pet1024': os.path.join(PARSED, 'Common', 'Icon', 'Pet1024'),
    '立绘 Pet256': os.path.join(PARSED, 'Common', 'Icon', 'Pet256'),
    '头像 HeadIcon': os.path.join(PARSED, 'Common', 'Icon', 'HeadIcon'),
    '高清头像 BigHeadIcon256': os.path.join(PARSED, 'Common', 'Icon', 'BigHeadIcon256'),
    '道具 Item190': os.path.join(PARSED, 'Common', 'Icon', 'Item190'),
    '战斗图集 BattleUI/Atlas': os.path.join(PARSED, 'BattleUI', 'Raw', 'Atlas'),
    '外观 Appearance/Icon': os.path.join(PARSED, 'Appearance', 'Raw', 'Icon'),
}
LOCAL = {
    '立绘 Pet1024': os.path.join(PROJ, 'sprites', 'pets'),
    '立绘 Pet256': os.path.join(PROJ, 'sprites', 'pets_256'),
    '头像 HeadIcon': os.path.join(PROJ, 'icons', 'pets', 'head'),
    '高清头像 BigHeadIcon256': os.path.join(PROJ, 'icons', 'pets', 'head_big'),
    '道具 Item190': os.path.join(PROJ, 'icons', 'items'),
    '战斗图集 BattleUI/Atlas': os.path.join(PROJ, 'icons', 'battle'),
    '外观 Appearance/Icon': os.path.join(PROJ, 'icons', 'appearance'),
}


def names(root, exts=('.png',)):
    out = set()
    for dp, _, fn in os.walk(root):
        for f in fn:
            if f.lower().endswith(exts):
                out.add(os.path.splitext(f)[0])
    return out


print('| 类别 | 数据提取 PNG | 本地 webp | 数据提取有/本地无 | 本地有/数据提取无 |')
print('|---|---|---|---|---|')
for k, src in SRC.items():
    if not os.path.isdir(src):
        print(f'| {k} | (目录不存在) | | | |')
        continue
    p = names(src)
    loc = LOCAL.get(k, '')
    l = names(loc, ('.webp', '.png')) if os.path.isdir(loc) else set()
    only_p = len(p - l)
    only_l = len(l - p)
    print(f'| {k} | {len(p)} | {len(l) if l else "—"} | {only_p} | {only_l} |')
    if only_p and k == '立绘 Pet1024':
        sample = '、'.join(sorted(p - l)[:12])
        print(f'|  · 新增样例 | {sample} | | | |')
