"""回填脚本：从多个数据源提取 game_base_conf_id / game_skill_id，写入 ../loy_pack_workspace/active_pack/ 的 JSON。

数据源（按优先级合并）：
- 精灵 game_base_conf_id：
  - rocom.aoe.top/pets/{id}.json（id 即 game_base_conf_id，localized.zh.name 是中文名）
- 技能 game_skill_id（三方合并）：
  - rocom-helper/skill_map.json（key 即 game_skill_id，name 是中文名）— 主源
  - rocom.aoe.top/pets/{id}.json 的 move_pool（精灵实际使用的技能及真实 game_skill_id）— 补充
  - pak-public-kit/.../SKILL_CONF.json（完整技能配置表，key 即 game_skill_id）— 补充

匹配逻辑：
- 名称归一化：罗马数字（Ⅴ→V）+ 去除零宽字符（U+200B 等），双向归一化后匹配
- 精灵：按 form.pet_name（中文名）匹配，写入 game_base_conf_id 到 form 和 pet 对象
- 技能：按 skill.name（中文名）匹配，写入 game_skill_id 到 skill 对象

用法：
  py tools/backfill_pack_game_ids.py [--dry-run]
"""
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')

# 路径配置
PROJECT_ROOT = Path(r'd:\VScodeWorkspace\loy_showdown')
PACKETS_DIR = PROJECT_ROOT / '..' / 'loy_pack_workspace' / 'active_pack'
PETS_JSON = PACKETS_DIR / 'pets.json'
SKILLS_JSON = PACKETS_DIR / 'skills.json'

# 数据源
AOE_PETS_DIR = PROJECT_ROOT / 'temp_references' / 'github_references' / 'rocom.aoe.top' / 'public' / 'data' / 'pets'
SKILL_MAP_JSON = PROJECT_ROOT / 'temp_references' / 'github_references' / 'rocom-helper' / 'data' / 'game' / 'skill_map.json'
PAK_SKILL_CONF = PROJECT_ROOT / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output' / 'data' / 'tables' / 'SKILL_CONF.json'

# 罗马数字 → 拉丁字母（用于权杖-Ⅴ 等精灵名归一化）
ROMAN_TO_LATIN = {
    'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V',
    'Ⅵ': 'VI', 'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X',
    'ⅰ': 'i', 'ⅱ': 'ii', 'ⅲ': 'iii', 'ⅳ': 'iv', 'ⅴ': 'v',
    'ⅵ': 'vi', 'ⅶ': 'vii', 'ⅷ': 'viii', 'ⅸ': 'ix', 'ⅹ': 'x',
}

# 零宽字符（U+200B ZERO WIDTH SPACE 等）
ZERO_WIDTH_RE = re.compile(r'[\u200b\u200c\u200d\ufeff]')


def normalize_name(name):
    """名称归一化：罗马数字转拉丁字母 + 去除零宽字符。

    用于让数据源（如 "权杖-V"）与 packets（如 "权杖-Ⅴ"）能匹配上。
    数据源 aoe.top 的"霹雳迪迪"前缀有零宽空格 U+200B，归一化后可匹配。
    """
    if not name:
        return ''
    # 1. 去除零宽字符
    name = ZERO_WIDTH_RE.sub('', name)
    # 2. 罗马数字 → 拉丁字母
    for roman, latin in ROMAN_TO_LATIN.items():
        name = name.replace(roman, latin)
    return name


def build_pet_name_to_game_ids():
    """从 rocom.aoe.top/pets/{id}.json 构建 {归一化中文名: [game_base_conf_id, ...]} 映射。"""
    mapping = defaultdict(list)
    if not AOE_PETS_DIR.exists():
        print(f'[ERROR] 数据源目录不存在: {AOE_PETS_DIR}')
        return mapping

    count = 0
    for json_file in AOE_PETS_DIR.glob('*.json'):
        try:
            game_id = int(json_file.stem)
            data = json.loads(json_file.read_text(encoding='utf-8'))
            # 中文名在 localized.zh.name
            name = (data.get('localized', {}) or {}).get('zh', {}).get('name')
            if name:
                # 归一化后作为 key（同时保留原名兜底）
                norm = normalize_name(name)
                if norm:
                    mapping[norm].append(game_id)
                    count += 1
        except Exception as e:
            print(f'[WARN] 解析 {json_file.name} 失败: {e}')

    print(f'[数据源] 精灵: 加载 {count} 个文件, {len(mapping)} 个不同归一化中文名')
    return mapping


def build_skill_name_to_game_ids():
    """合并三个数据源构建 {归一化中文名: set(game_skill_id)} 映射。

    数据源优先级（高→低）：skill_map.json > move_pool > SKILL_CONF.json
    但实际上是合并所有 ID（同名多 ID 都保留）。
    """
    mapping = defaultdict(set)

    # 1. skill_map.json（主源）
    if SKILL_MAP_JSON.exists():
        try:
            data = json.loads(SKILL_MAP_JSON.read_text(encoding='utf-8'))
            count = 0
            for key, entry in data.items():
                try:
                    game_id = int(key)
                    name = entry.get('name')
                    if name:
                        norm = normalize_name(name)
                        if norm:
                            mapping[norm].add(game_id)
                            count += 1
                except Exception:
                    pass
            print(f'[数据源] 技能 skill_map.json: 加载 {count} 个条目')
        except Exception as e:
            print(f'[ERROR] 解析 skill_map.json 失败: {e}')

    # 2. aoe.top move_pool（补充：精灵实际使用的技能及真实 game_skill_id）
    if AOE_PETS_DIR.exists():
        count = 0
        for json_file in AOE_PETS_DIR.glob('*.json'):
            try:
                data = json.loads(json_file.read_text(encoding='utf-8'))
                for m in data.get('move_pool', []) + data.get('move_stones', []):
                    name = (m.get('localized', {}) or {}).get('zh', {}).get('name') or m.get('name')
                    game_id = m.get('id')
                    if name and game_id:
                        norm = normalize_name(name)
                        if norm:
                            mapping[norm].add(game_id)
                            count += 1
            except Exception:
                pass
        print(f'[数据源] 技能 move_pool: 加载 {count} 个条目（合并去重后 +{len(mapping)} 个名称）')

    # 3. pak-public-kit SKILL_CONF.json（补充：完整技能配置表，覆盖过山车等）
    # 注意：SKILL_CONF.json 的字段语义与 skill_map.json 不同：
    #   - SKILL_CONF.json: name = 资源标识名（多个 game_skill_id 可共享同一资源名，如 7050340/7050350 都叫"肥皂泡"），
    #     flavor_text = 真实技能名（如 7050350 的 flavor_text="水花四溅"）
    #   - skill_map.json: name = 真实技能名
    # 因此这里必须用 flavor_text 而非 name 匹配，否则会把多个不同的技能错配到同一资源名。
    if PAK_SKILL_CONF.exists():
        try:
            data = json.loads(PAK_SKILL_CONF.read_text(encoding='utf-8'))
            # 顶层结构：{"RocoDataRows": {"7080130": {...}, ...}}
            rows = data.get('RocoDataRows', data) if isinstance(data, dict) else {}
            count = 0
            for key, entry in rows.items():
                try:
                    game_id = int(key)
                    # 优先使用 flavor_text（真实技能名），fallback 到 name（兼容无 flavor_text 的旧条目）
                    name = entry.get('flavor_text') or entry.get('name')
                    if name:
                        norm = normalize_name(name)
                        if norm:
                            mapping[norm].add(game_id)
                            count += 1
                except Exception:
                    pass
            print(f'[数据源] 技能 SKILL_CONF.json: 加载 {count} 个条目（合并去重后 +{len(mapping)} 个名称）')
        except Exception as e:
            print(f'[ERROR] 解析 SKILL_CONF.json 失败: {e}')

    # 转换 set → sorted list
    result = {k: sorted(v) for k, v in mapping.items()}
    print(f'[数据源] 技能合并后: {len(result)} 个不同归一化中文名')
    return result


def backfill_pets(pet_name_to_game_ids, dry_run=False):
    """回填 ../loy_pack_workspace/active_pack/pets.json 的 game_base_conf_id 字段。"""
    print('\n=== 回填 pets.json ===')
    if not PETS_JSON.exists():
        print(f'[ERROR] 文件不存在: {PETS_JSON}')
        return

    data = json.loads(PETS_JSON.read_text(encoding='utf-8'))
    pets = data.get('pets', [])
    total_forms = 0
    matched_forms = 0
    unmatched_names = set()

    for pet in pets:
        pet_name = pet.get('name', '')
        forms = pet.get('forms', [])
        pet_game_ids = set()

        for form in forms:
            total_forms += 1
            form_pet_name = form.get('pet_name', '')
            form_type = form.get('form_type', 'default')

            # 归一化名称后匹配
            norm = normalize_name(form_pet_name)
            game_ids = pet_name_to_game_ids.get(norm, [])

            # 如果 form 的 pet_name 没匹配到，尝试用 pet.name 匹配（default 形态）
            if not game_ids and form_type == 'default':
                norm_pet = normalize_name(pet_name)
                game_ids = pet_name_to_game_ids.get(norm_pet, [])

            if game_ids:
                matched_forms += 1
                pet_game_ids.update(game_ids)
                # 写入 form 级别的 game_base_conf_id（取第一个，主要的）
                form['game_base_conf_id'] = game_ids[0]
                if len(game_ids) > 1:
                    form['game_base_conf_ids'] = sorted(game_ids)
                else:
                    # 单 ID 时移除冗余的 game_base_conf_ids
                    form.pop('game_base_conf_ids', None)
            else:
                unmatched_names.add(f'{form_pet_name} ({form_type})')

        # 写入 pet 级别的 game_base_conf_id（default 形态的 ID）
        if pet_game_ids:
            sorted_ids = sorted(pet_game_ids)
            pet['game_base_conf_id'] = sorted_ids[0]
            if len(sorted_ids) > 1:
                pet['game_base_conf_ids'] = sorted_ids
            else:
                pet.pop('game_base_conf_ids', None)

    print(f'形态总数: {total_forms}')
    print(f'匹配成功: {matched_forms} ({matched_forms * 100 // total_forms}%)')
    print(f'匹配失败: {total_forms - matched_forms}')
    if unmatched_names:
        print(f'未匹配的名称:')
        for name in sorted(unmatched_names):
            print(f'  - {name}')

    if not dry_run:
        PETS_JSON.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding='utf-8',
        )
        print(f'[OK] 已写入 {PETS_JSON}')
    else:
        print(f'[DRY-RUN] 未写入文件')


def backfill_skills(skill_name_to_game_ids, dry_run=False):
    """回填 ../loy_pack_workspace/active_pack/skills.json 的 game_skill_id 字段。"""
    print('\n=== 回填 skills.json ===')
    if not SKILLS_JSON.exists():
        print(f'[ERROR] 文件不存在: {SKILLS_JSON}')
        return

    data = json.loads(SKILLS_JSON.read_text(encoding='utf-8'))
    skills = data.get('skills', [])
    total = len(skills)
    matched = 0
    unmatched_names = set()

    for skill in skills:
        name = skill.get('name', '')
        norm = normalize_name(name)
        game_ids = skill_name_to_game_ids.get(norm, [])

        if game_ids:
            matched += 1
            # 写入 game_skill_id（取第一个，主要的）
            skill['game_skill_id'] = game_ids[0]
            if len(game_ids) > 1:
                skill['game_skill_ids'] = sorted(game_ids)
            else:
                # 单 ID 时移除冗余的 game_skill_ids
                skill.pop('game_skill_ids', None)
        else:
            unmatched_names.add(name)

    print(f'技能总数: {total}')
    print(f'匹配成功: {matched} ({matched * 100 // total if total else 0}%)')
    print(f'匹配失败: {total - matched}')
    if unmatched_names:
        print(f'未匹配的名称:')
        for name in sorted(unmatched_names):
            print(f'  - {name}')

    if not dry_run:
        SKILLS_JSON.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding='utf-8',
        )
        print(f'[OK] 已写入 {SKILLS_JSON}')
    else:
        print(f'[DRY-RUN] 未写入文件')


def main():
    dry_run = '--dry-run' in sys.argv
    print(f'=== 回填 game_base_conf_id / game_skill_id 到 ../loy_pack_workspace/active_pack/ ===')
    print(f'模式: {"DRY-RUN（预览）" if dry_run else "写入"}')

    # 1. 构建数据源映射
    pet_name_to_game_ids = build_pet_name_to_game_ids()
    skill_name_to_game_ids = build_skill_name_to_game_ids()

    # 2. 回填
    backfill_pets(pet_name_to_game_ids, dry_run=dry_run)
    backfill_skills(skill_name_to_game_ids, dry_run=dry_run)

    print('\n=== 完成 ===')


if __name__ == '__main__':
    main()
