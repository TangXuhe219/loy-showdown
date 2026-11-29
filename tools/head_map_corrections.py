"""头像映射修正层（工具共享模块，2026-10-17 用户反馈#28「图标与精灵不一致」）。

问题：冻结 Dart 源 pet_asset_map.dart 的部分「形态 → 头像文件」条目指向的文件
**内容与文件名不符**（历史提取错名/错拷），直接消费会把 A 形态头像显示成 B 形态
（实证：海枝枝 3 形态名字内容 3-循环、圣代甜甜 head_big f 编号文件跨口味错配）。

修正依据：wiki 形态官方图标像素审计（双向互证），结论固化在
`tools/data/head_map_corrections.json`（含 was 现值守卫）。消费方：

- `tools/sync_web_assets.py`（Web TS 映射生成）
- `tools/sync_android_asset_maps.py`（Android KT 映射生成）

改修正表后重跑上述生成器即可生效；**禁止手改生成产物**。
"""

from __future__ import annotations

import json
import os

_HERE = os.path.dirname(os.path.realpath(__file__))
CORRECTIONS_PATH = os.path.join(_HERE, 'data', 'head_map_corrections.json')


def apply_head_corrections(maps: dict[str, dict[str, str]]) -> int:
    """把修正表应用到 {映射名: {key: file}}，返回应用条数。

    校验：只覆写「表里登记的 was 与现值一致」的条目；源值漂移时跳过并告警，
    防止 Dart 源变动后静默错改（L1-019 数据口径显性化）。
    """
    if not os.path.isfile(CORRECTIONS_PATH):
        return 0
    with open(CORRECTIONS_PATH, encoding='utf-8') as fp:
        doc = json.load(fp)
    applied = 0
    for item in doc.get('corrections', []):
        m = maps.get(item.get('map'))
        if m is None:
            continue
        key = item.get('key')
        if not key:
            continue
        # 2026-10-19（彩虹独角兽头像显示小独角兽）：Dart 源/高清表可能**缺少**某形态的
        # default 条目（只有 leader 条目），修正表需支持新增；仍要求显式 action=add。
        if key not in m:
            if item.get('action') == 'add' and item.get('file'):
                m[key] = item['file']
                applied += 1
            continue
        was = item.get('was')
        if was and m[key] != was:
            print(f'[WARN] 修正跳过（源值漂移）: {key} 现值={m[key]} 表登记={was}')
            continue
        if item.get('action') == 'remove':
            # 无内容相符文件：删条目，解析链回落下一级（自有立绘/首字占位）
            del m[key]
        else:
            m[key] = item['file']
        applied += 1
    return applied


# ── 形态真值图标覆写层（ADR-321 D1/P2，2026-11-09）─────────────────────────
#
# 背景：既有映射用资产名里的 `_f{种子formId}` 定位形态，formId 跨版本不稳定
# （DBT-DATA-067）⇒ 同物种两形态会绑到彼此的图（像素审计 349 条错绑，13 条已换、
# 336 条族内无正确文件）。游戏自身图标按 **conf id** 命名（`Icon/HeadIcon/<conf>.png`、
# `Icon/BigHeadIcon256/<conf>.png`），与名字/序号无关 ⇒ 以它作为形态头像真值。
#
# 生成方式：从数据提取目录按 conf 转 webp 落 `headicon[_256]_conf_<conf>.webp`，
# 并产出 `tools/data/head_icon_by_conf.json`（conf → stem）。本模块只负责**应用**：
# 把 `{pet}|{form_type}|{form_name}` 键经 seed（`pet_forms`）解析到 conf，再指向真值图标。
# 文件不存在即跳过（与 seed 补录层同一「文件存在即闸」纪律）。

CONF_ICONS_PATH = os.path.join(_HERE, 'data', 'head_icon_by_conf.json')
SEED_DB_PATH = os.path.join(os.path.dirname(_HERE), 'assets', 'seed_data', 'seed_rust.db')


def _seed_conf_index() -> tuple[dict[tuple[str, str, str], int], dict[int, tuple[str, str, str]]]:
    """seed 双向索引：`(pet, form_type, form_name) → conf` 与 `conf → 同名三元组`。

    反向索引用于**新增**映射条目（新精灵/新形态在冻结 Dart 源里整族缺失，
    只覆写既有键会把它们留成「无头像」）。
    """
    import sqlite3

    if not os.path.isfile(SEED_DB_PATH):
        return {}, {}
    conn = sqlite3.connect(SEED_DB_PATH)
    try:
        rows = conn.execute(
            "SELECT pet_name, form_type, COALESCE(form_name,''), game_pet_id FROM pet_forms "
            "WHERE game_pet_id IS NOT NULL"
        ).fetchall()
    finally:
        conn.close()
    forward = {(str(p), str(t), str(f)): int(c) for p, t, f, c in rows}
    reverse = {int(c): (str(p), str(t), str(f)) for p, t, f, c in rows}
    return forward, reverse


def apply_conf_icon_overrides(maps: dict[str, dict[str, str]]) -> int:
    """按 conf 真值图标覆写映射值（在人工修正层之后应用；文件存在即闸）。"""
    if not os.path.isfile(CONF_ICONS_PATH):
        return 0
    with open(CONF_ICONS_PATH, encoding='utf-8') as fp:
        by_conf: dict[str, dict[str, str]] = (json.load(fp).get('byConf') or {})
    if not by_conf:
        return 0
    index, reverse = _seed_conf_index()
    if not index:
        return 0
    web_root = os.path.join(
        os.path.dirname(_HERE), 'desktop', 'web', 'packages', 'web-app', 'public', 'assets', 'images'
    )
    applied = 0
    for map_name, mapping in maps.items():
        level = 'big' if 'Big' in map_name else 'head'
        sub = os.path.join(web_root, 'icons', 'pets', 'head_big' if level == 'big' else 'head')
        for key in list(mapping.keys()):
            parts = key.split('|')
            if len(parts) != 3:
                continue
            conf = index.get((parts[0], parts[1], parts[2]))
            if conf is None:
                continue
            stem = (by_conf.get(str(conf)) or {}).get('big' if level == 'big' else 'head')
            if not stem:
                continue
            if not os.path.isfile(os.path.join(sub, f'{stem}.webp')):
                continue
            if mapping[key] != stem:
                mapping[key] = stem
                applied += 1
        # 新精灵/新形态：冻结 Dart 源整族缺失 ⇒ 按 seed 补建条目（文件存在即闸）。
        for conf_text, stems in by_conf.items():
            stem = stems.get('big' if level == 'big' else 'head')
            if not stem or not os.path.isfile(os.path.join(sub, f'{stem}.webp')):
                continue
            try:
                triple = reverse.get(int(conf_text))
            except ValueError:
                continue
            if triple is None:
                continue
            key = f'{triple[0]}|{triple[1]}|{triple[2]}'
            if key not in mapping:
                mapping[key] = stem
                applied += 1
    return applied
