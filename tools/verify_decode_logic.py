"""精确验证阵容码解码逻辑（与 Dart lineup_code.dart + Lua PetUIModule.lua 完全一致）。

验证目标：
1. 两份真实游戏阵容码能否被正确解码
2. 长度校验是否通过
3. 每个字段解析是否正确
4. 对比 Dart 实现与 Lua 原版实现的一致性
"""
from __future__ import annotations
import re
import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'

# ── 与 Dart/Lua 完全一致的 Base64 字符集 ──────────────────────────────
BASE64CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'


def encode_filled_base64(original_num: int, required_bit_num: int) -> str:
    """与 Lua ShareModule:GetFilledBase64 / Dart encodeFilledBase64 一致。"""
    origin_res = ''
    original_num = original_num if original_num else 0
    if original_num == 0:
        origin_res = 'A'
    num = original_num
    while num > 0:
        remainder = num % 64
        origin_res += BASE64CHARS[remainder]
        num = num // 64
    origin_res = origin_res[::-1]  # 反转
    while len(origin_res) < required_bit_num:
        origin_res += '~'
    # 替换 + -> -, / -> _
    return origin_res.replace('+', '-').replace('/', '_')


def decode_filled_base64(encoded_str: str) -> int:
    """与 Lua ShareModule:DecodeFilledBase64 / Dart decodeFilledBase64 一致。"""
    # 恢复 - -> +, _ -> /
    restored = encoded_str.replace('-', '+').replace('_', '/')
    # 去除尾部 ~
    restored = re.sub(r'~+$', '', restored)
    num = 0
    for char in restored:
        pos = BASE64CHARS.find(char)
        if pos < 0:
            raise ValueError(f"阵容码含非法字符: '{char}'")  # ADR-063 D7：拒绝静默 0
        num = num * 64 + pos
    return num


def decode_lineup_code(encoded_str: str) -> dict | None:
    """与 Dart decodeLineupCode / Lua DecodeShareData 完全一致的解码逻辑。"""
    # 过滤注释行（以 # 开头）和空行，拼接为纯阵容码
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

    # 解析宠物数量（第3个字符，索引2）
    if len(encoded_str) < version_length + pet_num_mode:
        return None
    pet_num_char = encoded_str[version_length:version_length + pet_num_mode]
    pet_num = decode_filled_base64(pet_num_char)
    if pet_num <= 0 or pet_num > 6:
        return None

    # 计算期望长度
    pet_data_length = 35 * pet_num
    magic_id_length = 4
    team_type_length = 1
    attr_data_length = 4 * pet_num
    expected_length = version_length + pet_num_mode + pet_data_length + magic_id_length + team_type_length + attr_data_length

    # 3v3 模式
    expected_length2 = expected_length - 117

    print(f'  阵容码长度: {len(encoded_str)}')
    print(f'  6v6 期望长度: {expected_length}')
    print(f'  3v3 期望长度: {expected_length2}')

    if len(encoded_str) != expected_length and len(encoded_str) != expected_length2:
        print(f'  ❌ 长度不匹配！实际={len(encoded_str)}, 期望={expected_length} 或 {expected_length2}')
        return None

    # 判断是否为 3v3 模式
    actual_pet_data_length = pet_data_length
    actual_pet_num = pet_num
    if len(encoded_str) == expected_length2:
        actual_pet_data_length = 105
        actual_pet_num = 3
        print(f'  → 检测到 3v3 模式')

    # 解析各段数据（与 Dart substring 索引一致，从0开始）
    pet_data_str = encoded_str[version_length + pet_num_mode:version_length + pet_num_mode + actual_pet_data_length]
    magic_id_str = encoded_str[version_length + pet_num_mode + actual_pet_data_length:version_length + pet_num_mode + actual_pet_data_length + magic_id_length]
    team_type_str = encoded_str[version_length + pet_num_mode + actual_pet_data_length + magic_id_length:version_length + pet_num_mode + actual_pet_data_length + magic_id_length + team_type_length]
    attr_data_str = encoded_str[version_length + pet_num_mode + actual_pet_data_length + magic_id_length + team_type_length:]

    # 解码各字段
    version = decode_filled_base64(encoded_str[0:version_length])
    magic_id = None if magic_id_str == '0000' else decode_filled_base64(magic_id_str)
    team_type = decode_filled_base64(team_type_str)

    print(f'  版本号: {version}')
    print(f'  宠物数量: {pet_num} (实际: {actual_pet_num})')
    print(f'  共鸣魔法 ID: {magic_id}')
    print(f'  队伍类型: {team_type}')

    # 逐只解码宠物
    pets = []
    for i in range(actual_pet_num):
        pet_str = pet_data_str[i * 35:(i + 1) * 35]
        attr_str = attr_data_str[i * 4:(i + 1) * 4]

        # 全 0 表示空槽位
        if pet_str == '0' * 35:
            continue

        base_conf_id = decode_filled_base64(pet_str[0:5])
        blood_id = decode_filled_base64(pet_str[5:7])
        nature_id = decode_filled_base64(pet_str[7:9])
        nature_data_str = pet_str[9:15]
        skills_str = pet_str[15:35]

        # 解码 IV 个体值加点
        iv_attributes = []
        for j in range(3):
            part = nature_data_str[j * 2:(j + 1) * 2]
            if part != '00':
                iv_attributes.append(decode_filled_base64(part))

        # 解码技能 ID
        skill_ids = []
        for j in range(4):
            part = skills_str[j * 5:(j + 1) * 5]
            if part != '00000':
                skill_ids.append(decode_filled_base64(part))
            else:
                skill_ids.append(0)

        pos_attr_type = decode_filled_base64(attr_str[0:2])
        neg_attr_type = decode_filled_base64(attr_str[2:4])

        pets.append({
            'baseConfId': base_conf_id,
            'bloodId': blood_id,
            'natureId': nature_id,
            'ivAttributes': iv_attributes,
            'skillIds': skill_ids,
            'posAttrType': pos_attr_type,
            'negAttrType': neg_attr_type,
        })

    return {
        'version': version,
        'petNum': pet_num,
        'pets': pets,
        'magicId': magic_id,
        'teamType': team_type,
    }


# ── 血脉/性格/属性映射（与 Dart lineup_code.dart 一致）────────────────
BLOOD_ID_TO_ELEMENT = {
    2: '草', 3: '火', 4: '水', 5: '光', 6: '地', 7: '冰',
    8: '龙', 9: '电', 10: '毒', 11: '虫', 12: '武', 13: '翼',
    14: '萌', 15: '幽灵', 16: '恶', 17: '机械', 18: '幻',
}
NATURE_ID_TO_NAME = {
    1: '大胆', 2: '固执', 3: '调皮', 4: '勇敢', 5: '逞强',
    6: '稳重', 7: '天真', 8: '懒散', 9: '悠闲', 10: '坦率',
    11: '聪明', 12: '专注', 13: '偏执', 14: '冷静', 15: '理性',
    16: '警惕', 17: '温顺', 18: '害羞', 19: '慎重', 20: '焦虑',
    21: '胆小', 22: '急躁', 23: '开朗', 24: '莽撞', 25: '热情',
    26: '沉默', 27: '忧郁', 28: '平和', 29: '粗心', 30: '踏实',
}
ATTR_TYPE_TO_NAME = {79: 'HP', 80: '物攻', 81: '魔攻', 82: '物防', 83: '魔防', 84: '速度'}
NON_PERCENT_ATTR = {1: 'HP', 2: '物攻', 3: '魔攻', 4: '物防', 5: '魔防', 6: '速度'}


def query_pet_name(conn, base_conf_id):
    cur = conn.cursor()
    cur.execute('''
        SELECT pf.pet_name, pf.form_name, pf.pokedex_no
        FROM game_pet_id_maps g
        JOIN pet_forms pf ON pf.form_uid = g.local_pet_form_uid
        WHERE g.game_base_conf_id = ?
        LIMIT 1
    ''', (base_conf_id,))
    row = cur.fetchone()
    return (row[0], row[1], row[2]) if row else (None, None, None)


def query_skill_name(conn, game_skill_id):
    cur = conn.cursor()
    cur.execute('''
        SELECT s.name, s.category
        FROM game_skill_id_maps g
        JOIN skills s ON s.skill_uid = g.local_skill_uid
        WHERE g.game_skill_id = ?
        LIMIT 1
    ''', (game_skill_id,))
    row = cur.fetchone()
    return (row[0], row[1]) if row else (None, None)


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

    for idx, lineup_text in enumerate([LINEUP_1, LINEUP_2], 1):
        print(f'\n{"=" * 70}')
        print(f'阵容码 {idx} 解码结果')
        print(f'{"=" * 70}')
        result = decode_lineup_code(lineup_text)
        if result is None:
            print('  ❌ 解码失败！')
            continue

        print(f'\n  逐只宠物详情:')
        for i, pet in enumerate(result['pets'], 1):
            pet_name, form_name, pokedex_no = query_pet_name(conn, pet['baseConfId'])
            blood = BLOOD_ID_TO_ELEMENT.get(pet['bloodId'], f'未知({pet["bloodId"]})')
            nature = NATURE_ID_TO_NAME.get(pet['natureId'], f'未知({pet["natureId"]})')
            pos_attr = NON_PERCENT_ATTR.get(pet['posAttrType'], f'未知({pet["posAttrType"]})')
            neg_attr = NON_PERCENT_ATTR.get(pet['negAttrType'], f'未知({pet["negAttrType"]})')

            print(f'\n  【{i}号位】')
            print(f'    baseConfId: {pet["baseConfId"]} → DB精灵: {pet_name}({form_name}) 图鉴号{pokedex_no}')
            print(f'    血脉: {blood}(bloodId={pet["bloodId"]})')
            print(f'    性格: {nature}(natureId={pet["natureId"]}) +{pos_attr} -{neg_attr}')
            print(f'    IV加点: {[ATTR_TYPE_TO_NAME.get(a, a) for a in pet["ivAttributes"]]}')
            print(f'    技能ID: {pet["skillIds"]}')
            for j, sid in enumerate(pet['skillIds'], 1):
                if sid == 0:
                    print(f'      槽{j}: <空>')
                else:
                    sname, scat = query_skill_name(conn, sid)
                    print(f'      槽{j}: game_skill_id={sid} → DB技能: {sname}({scat})')

    conn.close()


if __name__ == '__main__':
    main()
