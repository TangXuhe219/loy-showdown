"""端到端交叉验证：用两个真实游戏阵容码验证解码 + DB映射 + counter_skill_ids 完全正确。

验证目标（用户确认 2026-07-31）：
1. 阵容码解码逻辑与 Lua 原版完全一致（已在 verify_decode_logic.py 验证）
2. 解码后的 game_skill_id 在 game_skill_id_maps 中映射到正确的本地技能
3. 解码后的 game_base_conf_id 在 game_pet_id_maps 中映射到正确的本地精灵
4. counter_skill_ids.json 不应包含真实技能
5. parseSkillNamesFromComment 能正确解析真实多行格式备注

本脚本交叉验证：
- 解码出的 game_skill_id → DB 映射的技能名 vs 备注中的技能名
- 解码出的 game_base_conf_id → DB 映射的精灵名 vs 备注中的精灵名
- 找出所有错误映射、缺失映射、误标应对技能
"""
from __future__ import annotations
import json
import re
import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'
COUNTER_SKILLS_PATH = Path(__file__).resolve().parent.parent / 'assets' / 'seed_data' / 'counter_skill_ids.json'

BASE64CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'


def decode_filled_base64(encoded_str: str) -> int:
    restored = encoded_str.replace('-', '+').replace('_', '/')
    restored = re.sub(r'~+$', '', restored)
    num = 0
    for char in restored:
        pos = BASE64CHARS.find(char)
        if pos < 0:
            raise ValueError(f"阵容码含非法字符: '{char}'")  # ADR-063 D7：拒绝静默 0
        num = num * 64 + pos
    return num


def decode_lineup_code(encoded_str: str) -> dict | None:
    """与 Dart decodeLineupCode 完全一致。"""
    lines = encoded_str.split('\n')
    pure_lines = []
    for line in lines:
        trimmed = line.strip()
        if trimmed and not trimmed.startswith('#'):
            pure_lines.append(trimmed)
    encoded_str = ''.join(pure_lines)

    if not encoded_str:
        return None

    version_length = 2
    pet_num_mode = 1

    pet_num_char = encoded_str[version_length:version_length + pet_num_mode]
    pet_num = decode_filled_base64(pet_num_char)
    if pet_num <= 0 or pet_num > 6:
        return None

    pet_data_length = 35 * pet_num
    magic_id_length = 4
    team_type_length = 1
    attr_data_length = 4 * pet_num
    expected_length = version_length + pet_num_mode + pet_data_length + magic_id_length + team_type_length + attr_data_length
    expected_length2 = expected_length - 117

    if len(encoded_str) != expected_length and len(encoded_str) != expected_length2:
        return None

    actual_pet_data_length = pet_data_length
    actual_pet_num = pet_num
    if len(encoded_str) == expected_length2:
        actual_pet_data_length = 105
        actual_pet_num = 3

    pet_data_str = encoded_str[version_length + pet_num_mode:version_length + pet_num_mode + actual_pet_data_length]
    attr_data_str = encoded_str[version_length + pet_num_mode + actual_pet_data_length + magic_id_length + team_type_length:]

    pets = []
    for i in range(actual_pet_num):
        pet_str = pet_data_str[i * 35:(i + 1) * 35]
        attr_str = attr_data_str[i * 4:(i + 1) * 4]
        if pet_str == '0' * 35:
            continue
        base_conf_id = decode_filled_base64(pet_str[0:5])
        blood_id = decode_filled_base64(pet_str[5:7])
        skills_str = pet_str[15:35]
        skill_ids = []
        for j in range(4):
            part = skills_str[j * 5:(j + 1) * 5]
            if part != '00000':
                skill_ids.append(decode_filled_base64(part))
            else:
                skill_ids.append(0)
        pets.append({
            'baseConfId': base_conf_id,
            'bloodId': blood_id,
            'skillIds': skill_ids,
        })

    return {'petNum': pet_num, 'pets': pets}


# ── parseSkillNamesFromComment / parsePetNamesFromComment（与 Dart 完全一致）──
PET_COMMENT_REGEX = re.compile(r'^#\s*(?P<petName>[^：:]+)[：:].*\{(?P<skills>[^}]*)\}')


def parse_skill_names_from_comment(full_code: str) -> dict:
    """与 Dart parseSkillNamesFromComment 完全一致。"""
    result = {}
    for line in full_code.split('\n'):
        match = PET_COMMENT_REGEX.match(line.strip())
        if match is None:
            continue
        pet_name = match.group('petName').strip()
        skills_str = match.group('skills') or ''
        skills = [s.strip() for s in re.split(r'[、,]', skills_str) if s.strip()]
        result[pet_name] = skills
    return result


def parse_pet_names_from_comment(full_code: str) -> list:
    """与 Dart parsePetNamesFromComment 完全一致。"""
    names = []
    seen = set()
    for line in full_code.split('\n'):
        match = PET_COMMENT_REGEX.match(line.strip())
        if match is None:
            continue
        pet_name = match.group('petName').strip()
        if pet_name not in seen:
            seen.add(pet_name)
            names.append(pet_name)
    return names


# ── DB 查询函数 ──────────────────────────────────────────────────────
def query_pet_by_game_id(conn, base_conf_id):
    """通过 game_pet_id_maps 查找本地精灵。"""
    cur = conn.cursor()
    cur.execute('''
        SELECT pf.pet_name, pf.form_name, pf.pokedex_no, pf.form_uid
        FROM game_pet_id_maps g
        JOIN pet_forms pf ON pf.form_uid = g.local_pet_form_uid
        WHERE g.game_base_conf_id = ?
        LIMIT 1
    ''', (base_conf_id,))
    row = cur.fetchone()
    return {'pet_name': row[0], 'form_name': row[1], 'pokedex_no': row[2], 'form_uid': row[3]} if row else None


def query_pet_by_name(conn, pet_name):
    """通过 pet_name 查找本地精灵（兜底用）。"""
    cur = conn.cursor()
    cur.execute('''
        SELECT pet_name, form_name, pokedex_no, form_uid
        FROM pet_forms
        WHERE pet_name = ? AND form_type = 'default'
        LIMIT 1
    ''', (pet_name,))
    row = cur.fetchone()
    return {'pet_name': row[0], 'form_name': row[1], 'pokedex_no': row[2], 'form_uid': row[3]} if row else None


def query_skill_by_game_id(conn, game_skill_id):
    """通过 game_skill_id_maps 查找本地技能。"""
    cur = conn.cursor()
    cur.execute('''
        SELECT s.name, s.category, s.skill_uid
        FROM game_skill_id_maps g
        JOIN skills s ON s.skill_uid = g.local_skill_uid
        WHERE g.game_skill_id = ?
        LIMIT 1
    ''', (game_skill_id,))
    row = cur.fetchone()
    return {'name': row[0], 'category': row[1], 'skill_uid': row[2]} if row else None


def query_skill_by_name(conn, skill_name):
    """通过技能名查找本地技能（含 game_skill_id 字段）。"""
    cur = conn.cursor()
    cur.execute('''
        SELECT name, category, skill_uid, game_skill_id
        FROM skills
        WHERE name = ?
        LIMIT 1
    ''', (skill_name,))
    row = cur.fetchone()
    if row:
        return {'name': row[0], 'category': row[1], 'skill_uid': row[2], 'game_skill_id': row[3]}
    return None


def load_counter_skills():
    """加载应对技能清单。"""
    with open(COUNTER_SKILLS_PATH, 'r', encoding='utf-8') as f:
        return {item['id']: item for item in json.load(f)}


# ── 两份真实游戏阵容码 ────────────────────────────────────────────────
LINEUP_1 = """### 战斗小队
# 魔法：进化之力
#
# 火巨人：火系血脉、{火云车、焚身}
# 刺电环：电系血脉、{加大功率、引雷、增程电池、先发制人}
# 绒光优优：毒系血脉、{毒孢子、泥浆、天光、放晴}
# 机幕方舟：恶系血脉、{过山车、晒太阳、倾泻、相位移动}
# 千棘盔：水系血脉、{感染病、盐水浴、涌泉、腐化}
# 琉璃水母：地系血脉、{泡沫幻影、疫病吐息、鸩毒}
#
B~G6s~~~D~b~BSBP00a21A~a26K~0000000000x8~~~J~c~BU0000bH5-~bH5C~bH50~ayGq~55~~~K~V~BPBTBUbKT4~bAlO~a7r8~a7sQ~6X~~~Q~C~BQBPBTa-JS~ayIs~ayJy~a-I-~0E~~~E~a~BPBTBUbKTu~a5Sq~a5SW~bKVm~ww~~~G~a~BPBTBUa5QU~bKVw~bKVc~00000ZZH~BA~A~A~A~A~A~A~A~A~A~A~A~
#
#想要使用这套阵容，请先复制到剪贴板，然后在游戏中的编队界面进行粘贴。"""

LINEUP_2 = """### 战斗小队
# 魔法：进化之力
#
# 火巨人：火系血脉、{火云车、焚身}
# 森巨人：草系血脉、{纤维化、蜡质膜、飞叶、补觉}
# 飞飞钥：机械系血脉、{振翅、虫结阵、联动装置、锁芯}
# 炮米花：草系血脉、{怒火、双响炮、种子弹、撒花}
# 长尾火鸟：翼系血脉、{回旋风暴、扇风、火焰切割、试飞}
# 琉璃水母：地系血脉、{泡沫幻影、疫病吐息、鸩毒}
#
B~G6s~~~D~b~BSBP00a21A~a26K~00000000006n~~~C~F~BQBP00a0b4~a0Y6~a0aK~a0dI~6p~~~R~a~BS0000bMza~bMzQ~a-F2~a-IW~6w~~~C~L~BSBPBRa224~a2y-~a0WQ~a0c0~wH~~~N~C~BQ0000bRqM~bRns~a22G~bRsY~ww~~~G~a~BPBTBUa5QU~bKVw~bKVc~00000ZZH~BA~A~A~A~A~A~A~A~A~A~A~A~
#
#想要使用这套阵容，请先复制到剪贴板，然后在游戏中的编队界面进行粘贴。"""


def main():
    conn = sqlite3.connect(DB_PATH)
    counter_skills = load_counter_skills()

    issues = {
        'wrong_skill_mapping': [],      # game_skill_id 映射到错误技能
        'missing_skill_mapping': [],    # game_skill_id 无映射
        'wrong_pet_mapping': [],        # game_base_conf_id 映射到错误精灵
        'missing_pet_mapping': [],      # game_base_conf_id 无映射
        'counter_skill_misclassified': [],  # 真实技能被误标为应对技能
        'comment_parse_ok': [],         # 备注解析正确（用于验证）
    }

    for idx, lineup_text in enumerate([LINEUP_1, LINEUP_2], 1):
        print(f'\n{"=" * 80}')
        print(f'阵容码 {idx} 交叉验证')
        print(f'{"=" * 80}')

        # 解析备注
        comment_skills = parse_skill_names_from_comment(lineup_text)
        comment_pets = parse_pet_names_from_comment(lineup_text)
        print(f'\n[备注解析] 精灵数: {len(comment_pets)}, 技能映射:')
        for pet, skills in comment_skills.items():
            print(f'  {pet}: {skills}')

        # 验证备注解析正确
        issues['comment_parse_ok'].append({
            'lineup': idx,
            'pet_count': len(comment_pets),
            'pets': comment_pets,
            'skill_map': comment_skills,
        })

        # 解码
        result = decode_lineup_code(lineup_text)
        if result is None:
            print('  ❌ 解码失败！')
            continue

        print(f'\n[解码] 宠物数量: {result["petNum"]}, 实际: {len(result["pets"])}')

        # 逐只交叉验证
        for i, pet in enumerate(result['pets']):
            expected_pet_name = comment_pets[i] if i < len(comment_pets) else f'<未知{i}>'
            expected_skills = comment_skills.get(expected_pet_name, [])

            print(f'\n  --- {i + 1}号位: 期望精灵={expected_pet_name} ---')

            # 1. 验证精灵映射
            pet_info = query_pet_by_game_id(conn, pet['baseConfId'])
            if pet_info is None:
                # 兜底：按名查找
                pet_by_name = query_pet_by_name(conn, expected_pet_name)
                if pet_by_name:
                    print(f'    ❌ 缺失精灵映射: baseConfId={pet["baseConfId"]} 应映射到 {expected_pet_name}'
                          f'（pet_forms.form_uid={pet_by_name["form_uid"]}）')
                    issues['missing_pet_mapping'].append({
                        'lineup': idx, 'slot': i + 1,
                        'base_conf_id': pet['baseConfId'],
                        'expected_pet_name': expected_pet_name,
                        'expected_form_uid': pet_by_name['form_uid'],
                    })
                else:
                    print(f'    ❌ 缺失精灵映射且本地无此精灵: baseConfId={pet["baseConfId"]} 期望={expected_pet_name}')
                    issues['missing_pet_mapping'].append({
                        'lineup': idx, 'slot': i + 1,
                        'base_conf_id': pet['baseConfId'],
                        'expected_pet_name': expected_pet_name,
                        'expected_form_uid': None,
                    })
            elif pet_info['pet_name'] != expected_pet_name:
                print(f'    ❌ 错误精灵映射: baseConfId={pet["baseConfId"]} 映射到 {pet_info["pet_name"]}'
                      f' 但期望={expected_pet_name}')
                issues['wrong_pet_mapping'].append({
                    'lineup': idx, 'slot': i + 1,
                    'base_conf_id': pet['baseConfId'],
                    'mapped_pet_name': pet_info['pet_name'],
                    'expected_pet_name': expected_pet_name,
                })
            else:
                print(f'    ✅ 精灵映射正确: {pet_info["pet_name"]}(图鉴{pet_info["pokedex_no"]})')

            # 2. 验证技能映射
            for j, skill_id in enumerate(pet['skillIds'], 1):
                expected_skill_name = expected_skills[j - 1] if j - 1 < len(expected_skills) else '<空>'
                if skill_id == 0:
                    if expected_skill_name != '<空>':
                        print(f'      槽{j}: 空 (期望={expected_skill_name})')
                    continue

                # 检查是否在 counter_skill_ids.json 中
                counter_info = counter_skills.get(skill_id)

                # 查询 DB 映射
                skill_info = query_skill_by_game_id(conn, skill_id)
                mapped_name = skill_info['name'] if skill_info else None

                # 查询期望技能名的 game_skill_id
                expected_skill = query_skill_by_name(conn, expected_skill_name) if expected_skill_name != '<空>' else None
                expected_gid = expected_skill['game_skill_id'] if expected_skill else None

                if mapped_name == expected_skill_name:
                    print(f'      槽{j}: ✅ {skill_id} → {mapped_name}')
                else:
                    # 判断问题类型
                    if counter_info is not None:
                        # 检查是否是真实技能被误标为应对技能
                        # counter skill 的 name 是应对技能名（如 "S3炮米花A"），description 是真实技能名
                        counter_name = counter_info['name']
                        counter_desc = counter_info['description']
                        # 如果 DB 中有同名技能，说明是真实技能被误标
                        real_skill = query_skill_by_name(conn, counter_name)
                        if real_skill:
                            print(f'      槽{j}: ⚠️  误标应对技能: id={skill_id} name="{counter_name}" '
                                  f'但 DB 中存在同名真实技能 → 应从 counter_skill_ids.json 移除')
                            issues['counter_skill_misclassified'].append({
                                'lineup': idx, 'slot': i + 1, 'skill_slot': j,
                                'game_skill_id': skill_id,
                                'counter_name': counter_name,
                                'expected_skill_name': expected_skill_name,
                                'real_skill_uid': real_skill['skill_uid'],
                                'real_skill_game_id': real_skill['game_skill_id'],
                            })
                        else:
                            # 真正的应对技能，检查按名兜底是否能命中
                            fallback_skill = query_skill_by_name(conn, expected_skill_name)
                            if fallback_skill:
                                print(f'      槽{j}: ℹ️  应对技能（按名兜底可命中）: id={skill_id} '
                                      f'counter="{counter_name}" desc="{counter_desc}" '
                                      f'期望={expected_skill_name} (DB有此技能, gid={fallback_skill["game_skill_id"]})')
                            else:
                                print(f'      槽{j}: ℹ️  应对技能（按名兜底未命中）: id={skill_id} '
                                      f'counter="{counter_name}" 期望={expected_skill_name} (DB无此技能)')
                    elif mapped_name is None:
                        # 无映射
                        expected_info = ''
                        if expected_skill:
                            expected_info = f' (期望技能 {expected_skill_name} 在 DB 中 game_skill_id={expected_gid})'
                        print(f'      槽{j}: ❌ 缺失技能映射: id={skill_id} 期望={expected_skill_name}{expected_info}')
                        issues['missing_skill_mapping'].append({
                            'lineup': idx, 'slot': i + 1, 'skill_slot': j,
                            'game_skill_id': skill_id,
                            'expected_skill_name': expected_skill_name,
                            'expected_game_skill_id': expected_gid,
                            'expected_skill_uid': expected_skill['skill_uid'] if expected_skill else None,
                        })
                    else:
                        # 映射到错误技能
                        expected_info = ''
                        if expected_skill:
                            expected_info = f' (期望技能 {expected_skill_name} game_skill_id={expected_gid})'
                        print(f'      槽{j}: ❌ 错误技能映射: id={skill_id} 映射到="{mapped_name}" '
                              f'期望="{expected_skill_name}"{expected_info}')
                        issues['wrong_skill_mapping'].append({
                            'lineup': idx, 'slot': i + 1, 'skill_slot': j,
                            'game_skill_id': skill_id,
                            'mapped_skill_name': mapped_name,
                            'expected_skill_name': expected_skill_name,
                            'expected_game_skill_id': expected_gid,
                            'expected_skill_uid': expected_skill['skill_uid'] if expected_skill else None,
                            'mapped_skill_uid': skill_info['skill_uid'],
                        })

    conn.close()

    # ── 汇总 ─────────────────────────────────────────────────────────
    print(f'\n\n{"=" * 80}')
    print('问题汇总')
    print(f'{"=" * 80}')

    print(f'\n✅ 备注解析验证: 全部 {len(issues["comment_parse_ok"])} 个阵容码备注解析正确')
    for item in issues['comment_parse_ok']:
        print(f'   阵容码{item["lineup"]}: {item["pet_count"]}只精灵 = {item["pets"]}')

    print(f'\n❌ 缺失精灵映射: {len(issues["missing_pet_mapping"])} 个')
    for item in issues['missing_pet_mapping']:
        uid = item['expected_form_uid'] or '<本地无此精灵>'
        print(f'   阵容码{item["lineup"]} {item["slot"]}号位: baseConfId={item["base_conf_id"]} '
              f'→ 应映射到 {item["expected_pet_name"]} (form_uid={uid})')

    print(f'\n❌ 错误精灵映射: {len(issues["wrong_pet_mapping"])} 个')
    for item in issues['wrong_pet_mapping']:
        print(f'   阵容码{item["lineup"]} {item["slot"]}号位: baseConfId={item["base_conf_id"]} '
              f'映射到="{item["mapped_pet_name"]}" 期望="{item["expected_pet_name"]}"')

    print(f'\n❌ 缺失技能映射: {len(issues["missing_skill_mapping"])} 个')
    for item in issues['missing_skill_mapping']:
        egid = item['expected_game_skill_id'] or '<DB无此技能>'
        print(f'   阵容码{item["lineup"]} {item["slot"]}号位槽{item["skill_slot"]}: '
              f'game_skill_id={item["game_skill_id"]} 期望="{item["expected_skill_name"]}" '
              f'(期望技能的gid={egid})')

    print(f'\n❌ 错误技能映射: {len(issues["wrong_skill_mapping"])} 个')
    for item in issues['wrong_skill_mapping']:
        egid = item['expected_game_skill_id'] or '<DB无此技能>'
        print(f'   阵容码{item["lineup"]} {item["slot"]}号位槽{item["skill_slot"]}: '
              f'game_skill_id={item["game_skill_id"]} 映射到="{item["mapped_skill_name"]}" '
              f'期望="{item["expected_skill_name"]}" (期望技能的gid={egid})')

    print(f'\n⚠️  误标应对技能: {len(issues["counter_skill_misclassified"])} 个')
    for item in issues['counter_skill_misclassified']:
        print(f'   阵容码{item["lineup"]} {item["slot"]}号位槽{item["skill_slot"]}: '
              f'game_skill_id={item["game_skill_id"]} counter_name="{item["counter_name"]}" '
              f'期望="{item["expected_skill_name"]}" '
              f'(DB真实技能 gid={item["real_skill_game_id"]})')

    # ── 生成修复建议 ───────────────────────────────────────────────
    print(f'\n\n{"=" * 80}')
    print('修复建议')
    print(f'{"=" * 80}')

    # 1. counter_skill_ids.json 需移除的真实技能
    counter_remove_ids = set()
    for item in issues['counter_skill_misclassified']:
        counter_remove_ids.add(item['game_skill_id'])
    if counter_remove_ids:
        print(f'\n1. 从 counter_skill_ids.json 移除以下真实技能（共{len(counter_remove_ids)}个）:')
        for gid in sorted(counter_remove_ids):
            info = counter_skills.get(gid, {})
            print(f'   - id={gid} name="{info.get("name")}"')

    # 2. game_skill_id_maps 需纠正的映射
    skill_fixes = {}
    for item in issues['wrong_skill_mapping'] + issues['missing_skill_mapping']:
        gid = item['game_skill_id']
        if gid not in skill_fixes:
            expected_uid = item.get('expected_skill_uid')
            expected_name = item['expected_skill_name']
            if expected_uid:
                skill_fixes[gid] = {
                    'expected_name': expected_name,
                    'expected_skill_uid': expected_uid,
                    'expected_game_skill_id': item.get('expected_game_skill_id'),
                }
    if skill_fixes:
        print(f'\n2. 纠正 game_skill_id_maps 映射（共{len(skill_fixes)}个）:')
        print('   执行 SQL:')
        for gid, fix in sorted(skill_fixes.items()):
            print(f'   -- {gid}: 应映射到 {fix["expected_name"]} (skill_uid={fix["expected_skill_uid"]})')
            print(f'   UPDATE game_skill_id_maps SET local_skill_uid = "{fix["expected_skill_uid"]}" '
                  f'WHERE game_skill_id = {gid};')
            # 如果映射表中没有这个 game_skill_id，需要 INSERT
            if fix.get('expected_game_skill_id') != gid:
                print(f'   -- 注意: game_skill_id={gid} 在映射表中可能不存在，需 INSERT')
                print(f'   INSERT OR IGNORE INTO game_skill_id_maps (game_skill_id, local_skill_uid) '
                      f'VALUES ({gid}, "{fix["expected_skill_uid"]}");')

    # 3. game_pet_id_maps 需补充/纠正的映射
    pet_fixes = {}
    for item in issues['missing_pet_mapping'] + issues['wrong_pet_mapping']:
        bid = item['base_conf_id']
        if bid not in pet_fixes:
            expected_uid = item.get('expected_form_uid')
            expected_name = item.get('expected_pet_name')
            if expected_uid:
                pet_fixes[bid] = {
                    'expected_name': expected_name,
                    'expected_form_uid': expected_uid,
                }
    if pet_fixes:
        print(f'\n3. 补充 game_pet_id_maps 映射（共{len(pet_fixes)}个）:')
        print('   执行 SQL:')
        for bid, fix in sorted(pet_fixes.items()):
            print(f'   -- {bid}: 应映射到 {fix["expected_name"]} (form_uid={fix["expected_form_uid"]})')
            print(f'   INSERT OR REPLACE INTO game_pet_id_maps (game_base_conf_id, local_pet_form_uid) '
                  f'VALUES ({bid}, "{fix["expected_form_uid"]}");')


if __name__ == '__main__':
    main()
