"""生成创作者 API 的精灵/技能目录（ADR-396 P1）。

从 `assets/seed_data/{pets,skills}.json` 投影出**字段白名单**目录（不含任何图片/描述字段），
输出 `core/battle-server/src/data/creator_catalog.json`，供服务端 `include_str!` 内嵌。

用法：
    python tools/export_creator_catalog.py

规则：
- 只输出协议/图鉴事实：id、名称、属性、种族值、特性名；技能 id/名称/属性/分类/能耗/威力/先制。
- **禁止**输出 icon_url / sprite_url / shiny_sprite_url / description / bwiki_link 等字段。
- catalogVersion = 投影后 JSON 的 sha256 前 12 位（数据变则版本变）。

路径边界：Path.resolve + is_relative_to(ROOT)，只读写仓库内固定文件。
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PETS = ROOT / 'assets' / 'seed_data' / 'pets.json'
SKILLS = ROOT / 'assets' / 'seed_data' / 'skills.json'
OUT = ROOT / 'core' / 'battle-server' / 'src' / 'data' / 'creator_catalog.json'


def checked_path(path: Path, must_exist: bool) -> Path:
    real = path.resolve()
    if not real.is_relative_to(ROOT):
        raise SystemExit(f'path outside repo: {real}')
    if must_exist and not real.is_file():
        raise SystemExit(f'missing file: {real}')
    return real


PETS = checked_path(PETS, True)
SKILLS = checked_path(SKILLS, True)
OUT = checked_path(OUT, False)


def project_pets(raw: dict) -> list[dict]:
    out: list[dict] = []
    for family in raw.get('pets', []):
        family_id = family.get('id')
        family_name = family.get('name') or ''
        for form in family.get('forms', []):
            stats = form.get('base_stats') or {}
            primary = form.get('primary_type') or ''
            secondary = form.get('secondary_type') or ''
            types = [t for t in (primary, secondary) if t]
            trait = form.get('trait') or {}
            trait_name = trait.get('name') or ''
            form_name = (form.get('form_name') or '').strip()
            out.append({
                'familyId': family_id,
                'familyName': family_name,
                'formId': form.get('id'),
                'pokedexNo': form.get('pokedex_no'),
                'formName': form_name or None,
                'formType': form.get('form_type') or 'default',
                'types': types,
                'baseStats': {
                    'hp': stats.get('hp'),
                    'attack': stats.get('attack'),
                    'magicAttack': stats.get('magic_attack'),
                    'defense': stats.get('defense'),
                    'magicDefense': stats.get('magic_defense'),
                    'speed': stats.get('speed'),
                },
                'traitNames': [trait_name] if trait_name else [],
            })
    out.sort(key=lambda p: (p.get('familyId') or 0, p.get('formId') or 0))
    return out


def project_skills(raw: dict) -> list[dict]:
    out: list[dict] = []
    for skill in raw.get('skills', []):
        cost = skill.get('cost') or {}
        cost_base = cost.get('base')
        if not isinstance(cost_base, int):
            cost_base = None
        power = skill.get('power')
        # 部分技能 power 是对象 `{type,value,description}`：只取数值，丢弃描述文本。
        if isinstance(power, dict):
            power = power.get('value')
        if not isinstance(power, int):
            power = None
        priority = skill.get('priority')
        if not isinstance(priority, int):
            priority = None
        out.append({
            'skillId': skill.get('id'),
            'name': skill.get('name') or '',
            'type': skill.get('type') or '',
            'category': skill.get('category') or '',
            'usage': skill.get('usage') or '',
            'cost': cost_base,
            'power': power,
            'priority': priority,
        })
    out.sort(key=lambda s: s.get('skillId') or 0)
    return out


def main() -> int:
    pets_raw = json.loads(PETS.read_text(encoding='utf-8'))
    skills_raw = json.loads(SKILLS.read_text(encoding='utf-8'))

    pets = project_pets(pets_raw)
    skills = project_skills(skills_raw)
    body = {'pets': pets, 'skills': skills}
    digest = hashlib.sha256(
        json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
    ).hexdigest()[:12]
    catalog = {
        'catalogVersion': f'cat_{digest}',
        'petCount': len(pets),
        'skillCount': len(skills),
        **body,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        json.dumps(catalog, ensure_ascii=False, separators=(',', ':')) + '\n',
        encoding='utf-8',
    )
    print(f'wrote {OUT}')
    print(f'catalogVersion={catalog["catalogVersion"]} pets={len(pets)} skills={len(skills)} '
          f'bytes={OUT.stat().st_size}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
