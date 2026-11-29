# -*- coding: utf-8 -*-
"""Bwiki 缺口盘点（只读诊断；2026-11-05 用户口径「Bwiki 有的先从 Bwiki 补」）。

对比三张 Bwiki 图鉴目录与本地种子库：
  - 精灵图鉴（含小头像 head_icon_url / 立绘 / 赛季 / 阶段）
  - 特性图鉴（含特性图标 feature_icon_url / 所属精灵）
  - 技能图鉴（含图标）
输出：本地缺失清单 + Bwiki 缺失清单 + 资源 URL，供后续补齐脚本消费。

不写库、不下载资源；仅把三张目录页快照落到 tools/_out/bwiki_audit/。
"""
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
PROJ = TOOLS.parent
sys.path.insert(0, str(TOOLS))

import logging

from bwiki_common import (
    create_session, fetch_page, parse_nrc_pet_catalog, parse_nrc_skill_catalog,
    parse_nrc_features, NRC_URL_PETS, NRC_URL_SKILLS, NRC_URL_FEATURES,
)

OUT = TOOLS / '_out' / 'bwiki_audit'
OUT.mkdir(parents=True, exist_ok=True)
DB = PROJ / 'assets' / 'seed_data' / 'seed_rust.db'


def get_page(session, url, name):
    p = OUT / f'{name}.html'
    if p.exists():
        return p.read_text(encoding='utf-8')
    html = fetch_page(session, url, logging.getLogger('audit'), timeout=60)
    if not html:
        raise RuntimeError(f'抓取失败: {url}')
    p.write_text(html, encoding='utf-8')
    return html


def main():
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    session = create_session()

    print('[1/3] 抓取精灵图鉴 ...')
    pets_html = get_page(session, NRC_URL_PETS, 'pets')
    bwiki_pets = parse_nrc_pet_catalog(pets_html)
    print(f'  Bwiki 卡片 {len(bwiki_pets)}')

    print('[2/3] 抓取特性图鉴 ...')
    feats_html = get_page(session, NRC_URL_FEATURES, 'features')
    bwiki_traits = parse_nrc_features(feats_html)
    print(f'  Bwiki 特性 {len(bwiki_traits)}')

    print('[3/3] 抓取技能图鉴 ...')
    skills_html = get_page(session, NRC_URL_SKILLS, 'skills')
    bwiki_skills = parse_nrc_skill_catalog(skills_html)
    print(f'  Bwiki 技能 {len(bwiki_skills)}')

    c = sqlite3.connect(str(DB))
    local_forms = list(c.execute(
        'SELECT form_uid, pokedex_no, pet_name, form_name, form_type, season, '
        'evolution_stage, family_id, evolves_from_uid, trait_name, icon_url, sprite_url FROM pet_forms'))
    local_traits = {r[0]: r[1] for r in c.execute('SELECT name, description FROM traits')}
    local_skills = {r[0]: r[1] for r in c.execute('SELECT name, category FROM skills')}

    # ── 精灵对比（按 pet_name + form_name；Bwiki form_name_raw 与本地 form_name 同口径） ──
    local_keys = {(f[2], f[3] or '') for f in local_forms}
    bwiki_keys = {(p['pet_name'], p['form_name_raw'] or '') for p in bwiki_pets}
    missing_pets = [p for p in bwiki_pets if (p['pet_name'], p['form_name_raw'] or '') not in local_keys]
    # 去重（同一 pet+form 可能多卡？保留 data-id 区分）
    extra_local = sorted(local_keys - bwiki_keys)

    # ── 特性对比（按名） ──
    bwiki_trait_names = {t['trait_name'] for t in bwiki_traits}
    missing_traits = [t for t in bwiki_traits if t['trait_name'] not in local_traits]
    extra_traits = sorted(set(local_traits) - bwiki_trait_names)
    # 本地特性图标缺失（按 icon_id 路径）
    icon_missing = []
    for name, desc in local_traits.items():
        row = c.execute('SELECT icon_id FROM traits WHERE name=?', (name,)).fetchone()
        icon = (row[0] if row else '') or ''
        rel = icon.replace('assets/', '', 1)
        if not icon or not (PROJ / 'assets' / rel).exists():
            icon_missing.append(name)

    # ── 技能对比（按名） ──
    bwiki_skill_names = {s.get('skill_name') or s.get('name') for s in bwiki_skills}
    missing_skills = [s for s in bwiki_skills if (s.get('skill_name') or s.get('name')) not in local_skills]
    extra_skills = sorted(set(local_skills) - bwiki_skill_names)

    report = {
        'generated_at': time.strftime('%Y-%m-%d %H:%M:%S'),
        'counts': {
            'bwiki_pets': len(bwiki_pets),
            'local_forms': len(local_forms),
            'bwiki_traits': len(bwiki_traits),
            'local_traits': len(local_traits),
            'bwiki_skills': len(bwiki_skills),
            'local_skills': len(local_skills),
        },
        'missing_pets': missing_pets,
        'local_only_keys': extra_local,
        'missing_traits': missing_traits,
        'local_only_traits': extra_traits,
        'local_trait_icon_missing': icon_missing,
        'missing_skills': missing_skills,
        'local_only_skills': extra_skills,
    }
    (OUT / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')

    print('\n===== 汇总 =====')
    print(f"Bwiki 精灵卡 {len(bwiki_pets)} / 本地形态 {len(local_forms)}；Bwiki 有本地缺 {len(missing_pets)} 卡")
    for p in missing_pets:
        print(f"  + {p['pet_name']} | form={p['form_name_raw']!r} | dex={p['pokedex_no']} | {p['season']} | {p['stage']} | head={bool(p['head_icon_url'])}")
    print(f"\nBwiki 特性 {len(bwiki_traits)} / 本地 {len(local_traits)}；Bwiki 有本地缺 {len(missing_traits)}")
    for t in missing_traits:
        print(f"  + {t['trait_name']} | icon={bool(t['feature_icon_url'])} | owners={len(t['owners'])} | {t['description'][:40]}")
    print(f"\n本地特性图标缺失 {len(icon_missing)}: {icon_missing[:20]}")
    print(f"\nBwiki 技能 {len(bwiki_skills)} / 本地 {len(local_skills)}；Bwiki 有本地缺 {len(missing_skills)}")
    for s in missing_skills[:40]:
        print(f"  + {s.get('skill_name') or s.get('name')}")
    print(f"\n本地独有特性 {len(extra_traits)}: {extra_traits}")
    print(f"本地独有技能 {len(extra_skills)}: {extra_skills[:40]}")
    print(f"\n报告: {OUT / 'report.json'}")


if __name__ == '__main__':
    main()
