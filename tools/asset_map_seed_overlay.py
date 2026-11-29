"""seed 派生资源映射补录层（2026-11-01，新精灵「整族无立绘/头像」根因修复）。

背景：Web TS 映射与 Android Kotlin 映射的唯一真相源是**冻结的**参考端
`loy_showdown_reference/lib/data/pet_asset_map.dart`（Flutter 参考端 2026-08-24 冻结）。
参考端不再更新 ⇒ 之后新增的精灵/形态永远进不了映射表：即使本地资产已落盘，
端侧仍按「首字占位 / 家族回落」渲染。实证（2026-10-29 BWIKI 增量批 12 个新形态）：
云梦豚 / 长江豚整族无图（无家族可回落 → 首字），10 个新变体无专属立绘（回落成
家族默认形态图）。

本层在「Dart 权威表」之上**只补不改**：

1. 仅当映射表缺该 `{名}|{形态类型}|{形态名}` 条目时才考虑补录；
2. 仅当目标 webp 文件**实际存在**于 assets 真相源目录时才补录——文件存在即闸，
   杜绝对不存在的文件生成映射（假命中比首字占位更难诊断，L1-019）；
3. 派生命名与 `tools/fetch_seed_assets.py` 完全同规则（同名才可加载）：
   立绘 `JL_{精灵拼音}[_{形态拼音}]`、头像 `headicon_{...}`、高清 `headicon_256_{...}`；
4. 派生名若已被表内其它 key 占用（同名不同形态），跳过并告警——禁止一图多形态。

消费方（改完重跑生成器即可生效，**禁止手改生成产物**）：
- `tools/sync_web_assets.py`（Web TS 映射：petSpriteMap / petHeadMap / petHeadBigMap）
- `tools/sync_android_asset_maps.py`（Android KT 映射：PetAssetMap / PetHeadAssetMap / PetHeadBigAssetMap）

✅ 符合 L1-016（收敛不变量：新精灵走同一派生规则）、L1-019（缺图显性告警，不静默占位）、
   L2-011（Web / Android 共用同一实现）
"""

from __future__ import annotations

import json
import os

from bwiki_common import PROJECT_ROOT, normalize_pinyin

SEED_PATH = os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'pets.json')
SKILLS_PATH = os.path.join(PROJECT_ROOT, 'assets', 'seed_data', 'skills.json')
SKILL_ICON_DIR = os.path.join(PROJECT_ROOT, 'assets', 'icons', 'skills')

# 映射名 → assets 真相源子目录（webp/png 任一存在即视为可达）
_ASSET_SUBDIRS = {
    'petSpriteAssetMap': ('images', 'sprites', 'pets'),
    'petHeadAssetMap': ('images', 'icons', 'pets', 'head'),
    'petHeadBigAssetMap': ('images', 'icons', 'pets', 'head_big'),
}


def form_key(family_name: str, form: dict) -> str:
    """映射 key：`{名}|{形态类型}|{形态名}`（首领/变体首领用形态自身 pet_name 作前缀）。"""
    form_type = form.get('form_type') or 'default'
    prefix = form.get('pet_name') if form_type in ('leader', 'variant_leader') else family_name
    return f"{prefix or ''}|{form_type}|{form.get('form_name') or ''}"


def base_names(form: dict) -> dict[str, str]:
    """按下载器命名规则派生三张表的基础文件名（不含扩展名）。"""
    pet_py = normalize_pinyin(form.get('pet_name') or '')
    form_name = form.get('form_name') or ''
    suffix = f'_{normalize_pinyin(form_name)}' if form_name else ''
    return {
        'petSpriteAssetMap': f'JL_{pet_py}{suffix}',
        'petHeadAssetMap': f'headicon_{pet_py}{suffix}',
        'petHeadBigAssetMap': f'headicon_256_{pet_py}{suffix}',
    }


def _asset_exists(map_name: str, base: str) -> bool:
    """真相源目录下 base.webp / base.png 是否存在。"""
    if not base:
        return False
    root = os.path.join(PROJECT_ROOT, 'assets', *_ASSET_SUBDIRS[map_name])
    for ext in ('.webp', '.png'):
        if os.path.isfile(os.path.join(root, base + ext)):
            return True
    return False


def apply_seed_overlay(maps: dict[str, dict[str, str]]) -> int:
    """就地补录 seed 中有、Dart 权威表没有的形态条目，返回新增条数。

    Args:
        maps: {映射名: {key: 基础文件名}}，就地修改（只增不改）。
    """
    if not os.path.isfile(SEED_PATH):
        print(f'[WARN] seed 缺失，跳过补录层: {SEED_PATH}')
        return 0
    with open(SEED_PATH, encoding='utf-8') as fp:
        seed = json.load(fp)

    used = {name: set(m.values()) for name, m in maps.items()}
    added = {name: 0 for name in maps}
    unresolved = []

    for family in seed.get('pets', []):
        family_name = family.get('name') or ''
        for form in family.get('forms', []):
            key = form_key(family_name, form)
            for map_name, base in base_names(form).items():
                table = maps.get(map_name)
                if table is None or key in table:
                    continue
                if not _asset_exists(map_name, base):
                    unresolved.append((map_name, key, base))
                    continue
                if base in used[map_name]:
                    print(f'[WARN] 补录跳过（文件名已被其它形态占用）: {key} → {base}')
                    continue
                table[key] = base
                used[map_name].add(base)
                added[map_name] += 1

    total = sum(added.values())
    if total:
        detail = '，'.join(f'{k} +{v}' for k, v in added.items() if v)
        print(f'[INFO] seed 派生补录层: 新增 {total} 条（{detail}）')
    return total


def apply_skill_overlay(skill_map: dict[str, str]) -> int:
    """技能图标拼音补录（冻结 Dart 源缺新技能 → Web/Android 技能图标缺失）。

    规则与精灵补录同口径（只增不改 + 文件存在闸）：
      - 只处理 skills.json 中 name 尚未出现在映射表的技能；
      - 目标文件 `assets/icons/skills/JN_{拼音}.png` 实际存在才补；
      - 值 = 拼音（消费端自行拼 JN_{拼音}.webp / .png）。

    Returns: 新增条数。
    """
    if not os.path.isfile(SKILLS_PATH):
        print(f'[WARN] skills.json 缺失，跳过技能补录: {SKILLS_PATH}')
        return 0
    with open(SKILLS_PATH, encoding='utf-8') as fp:
        data = json.load(fp)
    added = 0
    for skill in data.get('skills', []):
        name = (skill.get('name') or '').strip()
        if not name or name in skill_map:
            continue
        pinyin = normalize_pinyin(name)
        if not pinyin:
            continue
        png = os.path.join(SKILL_ICON_DIR, f'JN_{pinyin}.png')
        webp = os.path.join(SKILL_ICON_DIR, f'JN_{pinyin}.webp')
        if not (os.path.isfile(png) or os.path.isfile(webp)):
            continue
        skill_map[name] = pinyin
        added += 1
    if added:
        print(f'[INFO] 技能拼音补录层: 新增 {added} 条')
    return added
