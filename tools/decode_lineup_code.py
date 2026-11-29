"""解码阵容码并查询本地数据库，验证技能映射状态。

任务说明：
- 任务1：解码用户提供的阵容码，输出每只精灵的 game_skill_id 和技能槽位置
- 任务2：查询 skills 表和 game_skill_id_maps 表，验证指定技能和 ID 映射

阵容码结构（自定义 Base64 编码，与 lib/models/lineup_code.dart 一致）：
  [version:2][petNum:1][pet1:35]...[pet6:35][magicID:4][teamType:1][attr1:4]...[attr6:4]

每只宠物 35 字符：
  [baseConfId:5][bloodId:2][nature:2][natureData:6][skill1:5][skill2:5][skill3:5][skill4:5]

每只宠物属性 4 字符：
  [posAttr:2][negAttr:2]

解码逻辑来源：lib/models/lineup_code.dart 的 decodeLineupCode / decodeFilledBase64。
"""
from __future__ import annotations

import re
import sqlite3
import sys
from pathlib import Path

# ── 数据库路径（使用实际的 sqlite 文件，非空的 .db 是空文件）─────────
DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'

# ── 用户提供的阵容码（保留原始特殊字符）──────────────────────────────
# 注意：用户的输入使用 # 作为行分隔符（游戏内复制格式），
# 实际代码段是 #B~...~## 之间的部分（去掉首尾 # 标记）。
RAW_LINEUP_INPUT = (
    "### 战斗小队"
    "# 魔法：进化之力"
    "## 火巨人：火系血脉、{火云车、焚身}"
    "# 刺电环：电系血脉、{加大功率、引雷、增程电池、先发制人}"
    "# 绒光优优：毒系血脉、{毒孢子、泥浆、天光、放晴}"
    "# 机幕方舟：恶系血脉、{过山车、晒太阳、倾泻、相位移动}"
    "# 千棘盔：水系血脉、{感染病、盐水浴、涌泉、腐化}"
    "# 琉璃水母：地系血脉、{泡沫幻影、疫病吐息、鸩毒}"
    "#B~G6s~~~D~b~BSBP00a21A~a26K~0000000000x8~~~J~c~BU0000bH5-~bH5C~bH50~ayGq~55~~~"
    "K~V~BPBTBUbKT4~bAlO~a7r8~a7sQ~6X~~~"
    "Q~C~BQBPBTa-JS~ayIs~ayJy~a-I-~0E~~~"
    "E~a~BPBTBUbKTu~a5Sq~a5SW~bKVm~ww~~~"
    "G~a~BPBTBUa5QU~bKVw~bKVc~00000ZZH~"
    "BA~A~A~A~A~A~A~A~A~A~A~A~A~"
    "##"
)

# ── 任务1 重点关注的 game_skill_id 列表 ─────────────────────────────
KEY_IDS = [7040650, 7120270, 7120220, 7070290, 7070270, 7120230, 7120251]

# ── 任务2 要在 skills 表验证的技能名 ─────────────────────────────────
TASK2_SKILL_NAMES = ['焚身', '腐化', '鸩毒', '相位移动', '过山车', '焚炎斩']

# ── 任务2 要在 game_skill_id_maps 表验证的 ID ────────────────────────
TASK2_MAP_IDS = [7040650, 7120270, 7120251, 7070290]

# ── 自定义 Base64 编解码（与 lineup_code.dart 完全一致） ──────────────
_BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"


def _restore_chars(s: str) -> str:
    """对应 lineup_code.dart 的 _restoreChars：- → +，_ → /"""
    return s.replace("-", "+").replace("_", "/")


def decode_filled_base64(encoded: str) -> int:
    """对应 lineup_code.dart 的 decodeFilledBase64。

    解码规则：
    1. `-` → `+`，`_` → `/`
    2. 去除尾部 `~` 填充
    3. 按大端序解析 64 进制数值

    ADR-063 D7（2026-09-25）：非法字符抛 ValueError 而非静默返回 0——坏字符会把
    该字段变成 0 而非报错（近似值静默流入下游，L1-019）；与 Kotlin/TS 端严格化同批。
    """
    restored = _restore_chars(encoded)
    restored = re.sub(r'~+$', '', restored)
    num = 0
    for ch in restored:
        pos = _BASE64_CHARS.find(ch)
        if pos < 0:
            raise ValueError(f"阵容码含非法字符: '{ch}'")
        num = num * 64 + pos
    return num


# ── 血脉 ID → 中文名（与 _bloodIdToElementType 对应）─────────────────
BLOOD_ID_TO_NAME = {
    0: "无(默认)", 1: "普通(默认)",
    2: "草系血脉", 3: "火系血脉", 4: "水系血脉", 5: "光系血脉",
    6: "地系血脉", 7: "冰系血脉", 8: "龙系血脉", 9: "电系血脉",
    10: "毒系血脉", 11: "虫系血脉", 12: "格斗血脉", 13: "翼系血脉",
    14: "萌系血脉", 15: "幽系血脉", 16: "恶系血脉", 17: "机械血脉",
    18: "幻系血脉", 19: "首领血脉",
}

# ── 共鸣魔法 ID → 名称（与 game_pet_id_maps 共鸣魔法表对应）──────────
MAGIC_ID_TO_NAME = {
    104002: "愿力强化",
    104007: "进化之力",
}

# ── 性格 ID → 名称（与 lineup_code.dart natureIdToName 一致）─────────
NATURE_ID_TO_NAME = {
    1: "大胆", 2: "固执", 3: "调皮", 4: "勇敢", 5: "逞强",
    6: "稳重", 7: "天真", 8: "懒散", 9: "悠闲", 10: "坦率",
    11: "聪明", 12: "专注", 13: "偏执", 14: "冷静", 15: "理性",
    16: "警惕", 17: "温顺", 18: "害羞", 19: "慎重", 20: "焦虑",
    21: "胆小", 22: "急躁", 23: "开朗", 24: "莽撞", 25: "热情",
    26: "沉默", 27: "忧郁", 28: "平和", 29: "粗心", 30: "踏实",
}

ATTR_TYPE_TO_NAME = {
    1: "生命", 2: "物攻", 3: "魔攻", 4: "物防", 5: "魔防", 6: "速度",
    79: "生命%", 80: "物攻%", 81: "魔攻%", 82: "物防%", 83: "魔防%", 84: "速度%",
}


def extract_code_segment(raw_input: str) -> str:
    """从用户输入中提取实际的阵容码字符串。

    用户输入格式：使用 # 作为行分隔符（游戏内复制格式），
    实际代码段是 #B~...~## 之间的部分。

    策略：
    1. 按 # 分割输入
    2. 过滤掉空段和包含中文/说明文字的注释段
    3. 剩余的纯 Base64 段拼接为实际代码
    """
    # 按 # 分割
    segments = raw_input.split('#')
    # 只保留只含 Base64 字符（A-Za-z0-9+-/_~）的段
    code_chars_re = re.compile(r'^[A-Za-z0-9+\-/_~]+$')
    code_parts = []
    for seg in segments:
        s = seg.strip()
        if not s:
            continue
        if code_chars_re.match(s):
            code_parts.append(s)
    return ''.join(code_parts)


def parse_lineup_comments(raw_input: str) -> list[dict]:
    """从用户输入的 # 注释行中解析精灵备注信息。

    注释格式：# 精灵名：血脉、{技能1、技能2、技能3、技能4}

    返回 [{pet_name, bloodline, skill_names: [...]}, ...]
    """
    segments = raw_input.split('#')
    pets_info = []
    # 匹配 "精灵名：血脉、{技能列表}" 格式
    pattern = re.compile(r'^\s*([^：\s]+)\s*[:：]\s*([^、{]+?)\s*[、,，]\s*\{([^}]+)\}\s*$')
    for seg in segments:
        s = seg.strip()
        if not s:
            continue
        m = pattern.match(s)
        if m:
            pet_name = m.group(1).strip()
            bloodline = m.group(2).strip()
            # 技能列表用 、 或 , 分隔
            skill_names = [x.strip() for x in re.split(r'[、,，]', m.group(3)) if x.strip()]
            pets_info.append({
                'pet_name': pet_name,
                'bloodline': bloodline,
                'skill_names': skill_names,
            })
    return pets_info


def decode_lineup(encoded_str: str) -> tuple[dict | None, str | None]:
    """对应 lineup_code.dart 的 decodeLineupCode。

    返回 (result, warning)。若格式无效返回 (None, error_msg)。

    注意：用户提供的阵容码末尾多出 2 个字符（`A~`，解码为 0），
    推测为游戏新版本的校验和/后缀。本函数在长度不匹配时会尝试
    裁剪尾部多余字符并打印警告，以保证可解码性。
    """
    if not encoded_str:
        return None, "空字符串"

    version_length = 2
    pet_num_mode = 1

    if len(encoded_str) < version_length + pet_num_mode:
        return None, "长度不足"
    pet_num = decode_filled_base64(encoded_str[version_length:version_length + pet_num_mode])
    if pet_num <= 0 or pet_num > 6:
        return None, f"petNum 无效: {pet_num}"

    pet_data_length = 35 * pet_num
    magic_id_length = 4
    team_type_length = 1
    attr_data_length = 4 * pet_num
    expected_length = (version_length + pet_num_mode + pet_data_length
                       + magic_id_length + team_type_length + attr_data_length)
    expected_length2 = expected_length - 117  # 3v3 模式

    warning = None
    # 长度不匹配时尝试裁剪尾部多余字符（兼容游戏新版后缀）
    if len(encoded_str) != expected_length and len(encoded_str) != expected_length2:
        if len(encoded_str) > expected_length:
            extra = len(encoded_str) - expected_length
            warning = (f"阵容码长度 {len(encoded_str)} 超出 6v6 期望 {expected_length}，"
                       f"裁剪尾部 {extra} 字符（{encoded_str[expected_length:]!r}），推测为新版后缀")
            encoded_str = encoded_str[:expected_length]
        elif len(encoded_str) > expected_length2:
            extra = len(encoded_str) - expected_length2
            warning = (f"阵容码长度 {len(encoded_str)} 超出 3v3 期望 {expected_length2}，"
                       f"裁剪尾部 {extra} 字符（{encoded_str[expected_length2:]!r}）")
            encoded_str = encoded_str[:expected_length2]
        else:
            return None, (f"长度 {len(encoded_str)} 不匹配 6v6({expected_length}) "
                          f"或 3v3({expected_length2})")

    actual_pet_data_length = pet_data_length
    actual_pet_num = pet_num
    if len(encoded_str) == expected_length2:
        actual_pet_data_length = 105
        actual_pet_num = 3

    pet_data_str = encoded_str[version_length + pet_num_mode:
                               version_length + pet_num_mode + actual_pet_data_length]
    magic_id_str = encoded_str[version_length + pet_num_mode + actual_pet_data_length:
                               version_length + pet_num_mode + actual_pet_data_length + magic_id_length]
    team_type_str = encoded_str[version_length + pet_num_mode + actual_pet_data_length + magic_id_length:
                                version_length + pet_num_mode + actual_pet_data_length + magic_id_length + team_type_length]
    attr_data_str = encoded_str[version_length + pet_num_mode + actual_pet_data_length + magic_id_length + team_type_length:]

    magic_id = None if magic_id_str == "0000" else decode_filled_base64(magic_id_str)
    team_type = decode_filled_base64(team_type_str)
    version = decode_filled_base64(encoded_str[:version_length])

    pets = []
    for i in range(actual_pet_num):
        pet_str = pet_data_str[i * 35: (i + 1) * 35]
        attr_str = attr_data_str[i * 4: (i + 1) * 4]
        if pet_str == "0" * 35:
            continue
        pets.append(_decode_pet(pet_str, attr_str))

    return {
        "version": version,
        "petNum": pet_num,
        "pets": pets,
        "magicId": magic_id,
        "teamType": team_type,
        "_raw_length": len(encoded_str),
        "_expected_length": expected_length,
        "_expected_length2": expected_length2,
        "_actual_pet_num": actual_pet_num,
    }, warning


def _decode_pet(pet_str: str, attr_str: str) -> dict:
    """对应 lineup_code.dart 的 _decodePetInfo。"""
    base_conf_id = decode_filled_base64(pet_str[0:5])
    blood_id = decode_filled_base64(pet_str[5:7])
    nature_id = decode_filled_base64(pet_str[7:9])
    nature_data_str = pet_str[9:15]
    skills_str = pet_str[15:35]

    iv_attrs = []
    for i in range(3):
        part = nature_data_str[i * 2: (i + 1) * 2]
        if part != "00":
            iv_attrs.append(decode_filled_base64(part))

    skill_ids = []
    for i in range(4):
        part = skills_str[i * 5: (i + 1) * 5]
        if part == "00000":
            skill_ids.append(0)
        else:
            skill_ids.append(decode_filled_base64(part))

    pos_attr = decode_filled_base64(attr_str[0:2])
    neg_attr = decode_filled_base64(attr_str[2:4])

    return {
        "baseConfId": base_conf_id,
        "bloodId": blood_id,
        "natureId": nature_id,
        "ivAttributes": iv_attrs,
        "skillIds": skill_ids,
        "posAttrType": pos_attr,
        "negAttrType": neg_attr,
        "_raw_pet": pet_str,
        "_raw_attr": attr_str,
    }


def query_pet_name(conn: sqlite3.Connection, base_conf_id: int) -> tuple[str | None, str | None, int | None]:
    """通过 baseConfId 查询精灵名。

    查询策略：优先通过 game_pet_id_maps 反查；失败则无法定位。
    返回 (pet_name, form_name, pokedex_no)
    """
    cur = conn.cursor()
    cur.execute("""
        SELECT pf.pet_name, pf.form_name, pf.pokedex_no
        FROM game_pet_id_maps g
        JOIN pet_forms pf ON pf.form_uid = g.local_pet_form_uid
        WHERE g.game_base_conf_id = ?
        ORDER BY g.is_player_version DESC
        LIMIT 1
    """, (base_conf_id,))
    row = cur.fetchone()
    if row:
        return row[0], row[1], row[2]
    return None, None, None


def query_skill_info(conn: sqlite3.Connection, game_skill_id: int) -> dict | None:
    """通过 game_skill_id 查询技能信息。

    查询策略：
    1. 优先走 game_skill_id_maps JOIN skills（玩家版本映射）
    2. 兜底：直接按 skills.game_skill_id 查（映射表不完整时）

    返回 {skill_uid, name, category, is_real_skill, is_effect_container, mapped: bool}
    """
    if game_skill_id == 0:
        return None
    cur = conn.cursor()
    # 优先走映射表
    cur.execute("""
        SELECT s.skill_uid, s.name, s.category, s.is_real_skill, s.is_effect_container
        FROM game_skill_id_maps g
        JOIN skills s ON s.skill_uid = g.local_skill_uid
        WHERE g.game_skill_id = ?
        ORDER BY g.is_player_version DESC
        LIMIT 1
    """, (game_skill_id,))
    row = cur.fetchone()
    if row:
        return {
            'skill_uid': row[0], 'name': row[1], 'category': row[2],
            'is_real_skill': row[3], 'is_effect_container': row[4], 'mapped': True,
        }
    # 兜底：直接按 skills.game_skill_id 查
    cur.execute("""
        SELECT skill_uid, name, category, is_real_skill, is_effect_container
        FROM skills WHERE game_skill_id = ?
    """, (game_skill_id,))
    row = cur.fetchone()
    if row:
        return {
            'skill_uid': row[0], 'name': row[1], 'category': row[2],
            'is_real_skill': row[3], 'is_effect_container': row[4], 'mapped': False,
        }
    return None


def main():
    if not DB_PATH.exists():
        print(f"ERROR: 数据库文件不存在: {DB_PATH}", file=sys.stderr)
        sys.exit(1)

    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row

    try:
        # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        # 任务1：解码阵容码
        # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        print("=" * 80)
        print("任务1：解码阵容码")
        print("=" * 80)

        # 1.1 解析备注信息
        comments_info = parse_lineup_comments(RAW_LINEUP_INPUT)
        print("\n--- 1.1 阵容备注解析（从 # 注释行提取）---")
        for i, info in enumerate(comments_info, 1):
            print(f"  [{i}] {info['pet_name']} | {info['bloodline']} | 技能: {info['skill_names']}")

        # 1.2 提取实际阵容码
        code = extract_code_segment(RAW_LINEUP_INPUT)
        print(f"\n--- 1.2 提取的阵容码 ---")
        print(f"  {code}")
        print(f"  长度: {len(code)}")

        # 1.3 解码
        result, warning = decode_lineup(code)
        if result is None:
            print(f"\nERROR: 阵容码格式无效，无法解码: {warning}", file=sys.stderr)
            sys.exit(1)

        print(f"\n--- 1.3 阵容整体结构 ---")
        if warning:
            print(f"  ⚠️ 警告: {warning}")
        print(f"  版本号       : {result['version']}")
        print(f"  宠物数量     : {result['petNum']} (实际槽位数: {result['_actual_pet_num']})")
        print(f"  队伍类型     : {result['teamType']}")
        magic_id = result['magicId']
        magic_name = MAGIC_ID_TO_NAME.get(magic_id, '<未识别>') if magic_id else '无'
        print(f"  共鸣魔法 ID  : {magic_id} → {magic_name}")
        print(f"  原始长度     : {result['_raw_length']} (6v6 期望={result['_expected_length']}, 3v3 期望={result['_expected_length2']})")

        # 1.4 逐只精灵解码详情
        print(f"\n--- 1.4 逐只精灵解码详情 ---")
        decoded_pets = result["pets"]
        all_decoded_skill_ids = []  # 收集所有解码出的 skill_id 用于后续汇总

        for idx, pet in enumerate(decoded_pets, 1):
            pet_name, form_name, pokedex_no = query_pet_name(conn, pet["baseConfId"])
            nature_name = NATURE_ID_TO_NAME.get(pet["natureId"], f"<未知 natureId={pet['natureId']}>")
            blood_name = BLOOD_ID_TO_NAME.get(pet["bloodId"], f"<未知 bloodId={pet['bloodId']}>")
            pos_attr_name = ATTR_TYPE_TO_NAME.get(pet["posAttrType"], f"<id={pet['posAttrType']}>")
            neg_attr_name = ATTR_TYPE_TO_NAME.get(pet["negAttrType"], f"<id={pet['negAttrType']}>")
            iv_attr_names = [ATTR_TYPE_TO_NAME.get(a, f"<id={a}>") for a in pet["ivAttributes"]]

            # 备注信息（与解码位置对应）
            comment = comments_info[idx - 1] if idx - 1 < len(comments_info) else None
            comment_skills = comment['skill_names'] if comment else []
            comment_pet_name = comment['pet_name'] if comment else '<无备注>'
            comment_blood = comment['bloodline'] if comment else '<无备注>'

            # 数据库中的精灵名
            db_display = pet_name or '<数据库未找到>'
            if pet_name and form_name:
                db_display = f"{pet_name}({form_name})"

            print(f"\n【{idx}号位】")
            print(f"  备注精灵名   : {comment_pet_name}")
            print(f"  数据库精灵名  : {db_display}" + (f"  (图鉴号 {pokedex_no})" if pokedex_no else ""))
            print(f"  baseConfId   : {pet['baseConfId']}")
            print(f"  备注血脉     : {comment_blood}")
            print(f"  解码血脉     : {blood_name}  (bloodId={pet['bloodId']})")
            print(f"  性格         : {nature_name}  (natureId={pet['natureId']})")
            print(f"  posAttr      : {pos_attr_name} (type={pet['posAttrType']})")
            print(f"  negAttr      : {neg_attr_name} (type={pet['negAttrType']})")
            print(f"  IV 加点      : {iv_attr_names}  (raw={pet['ivAttributes']})")
            print(f"  技能槽位     :")
            for j, sid in enumerate(pet["skillIds"], 1):
                all_decoded_skill_ids.append(sid)
                comment_sname = comment_skills[j - 1] if j - 1 < len(comment_skills) else '<备注未列出>'
                sinfo = query_skill_info(conn, sid)
                if sid == 0:
                    print(f"    槽位{j}  : <空槽位>")
                elif sinfo:
                    mapped_tag = "映射表" if sinfo['mapped'] else "skills表兜底"
                    print(f"    槽位{j}  : game_skill_id={sid}")
                    print(f"           备注技能名 : {comment_sname}")
                    print(f"           DB技能名   : {sinfo['name']}  (skill_uid={sinfo['skill_uid']})")
                    print(f"           category={sinfo['category']}, real={sinfo['is_real_skill']}, "
                          f"container={sinfo['is_effect_container']}  [{mapped_tag}]")
                else:
                    print(f"    槽位{j}  : game_skill_id={sid}")
                    print(f"           备注技能名 : {comment_sname}")
                    print(f"           DB技能名   : <数据库未找到>")
            print(f"  原始35字符   : {pet['_raw_pet']}")
            print(f"  原始4字符    : {pet['_raw_attr']}")

        # 1.5 重点关注的 ID 位置汇总
        print(f"\n--- 1.5 重点关注的 game_skill_id 在阵容中的位置 ---")
        print(f"  关注 ID 列表: {KEY_IDS}")
        # 建立反向索引：skill_id → [(pet_idx, slot_idx)]
        id_positions: dict[int, list[tuple[int, int]]] = {}
        for pet_idx, pet in enumerate(decoded_pets, 1):
            for slot_idx, sid in enumerate(pet["skillIds"], 1):
                id_positions.setdefault(sid, []).append((pet_idx, slot_idx))

        for kid in KEY_IDS:
            positions = id_positions.get(kid, [])
            # 获取该 ID 在 DB 中的技能名
            sinfo = query_skill_info(conn, kid)
            db_name = sinfo['name'] if sinfo else '<DB未找到>'
            if positions:
                pos_str = ', '.join(f"{p[0]}号位槽位{p[1]}" for p in positions)
                print(f"  {kid}: ✅ 在阵容中 → {pos_str}  (DB名: {db_name})")
            else:
                print(f"  {kid}: ❌ 不在阵容中  (DB名: {db_name})")

        # 1.6 所有解码出的 skill_id 汇总
        print(f"\n--- 1.6 阵容中所有 game_skill_id 汇总 ---")
        seen = set()
        for sid in all_decoded_skill_ids:
            if sid in seen:
                continue
            seen.add(sid)
            if sid == 0:
                print(f"  0: <空槽位>")
                continue
            sinfo = query_skill_info(conn, sid)
            db_name = sinfo['name'] if sinfo else '<DB未找到>'
            mapped_tag = '映射表' if (sinfo and sinfo['mapped']) else ('skills表兜底' if sinfo else '未找到')
            print(f"  {sid}: {db_name}  [{mapped_tag}]")

        # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        # 任务2：数据库验证
        # ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        print("\n" + "=" * 80)
        print("任务2：数据库验证")
        print("=" * 80)

        # 2.1 验证指定技能名在 skills 表中是否存在
        print(f"\n--- 2.1 skills 表技能名验证 ---")
        print(f"  目标技能名: {TASK2_SKILL_NAMES}")
        print()
        cur = conn.cursor()
        for name in TASK2_SKILL_NAMES:
            # 精确匹配 + 模糊匹配
            cur.execute("""
                SELECT skill_uid, game_skill_id, name, category, is_real_skill, is_effect_container
                FROM skills WHERE name = ? OR name LIKE ?
                ORDER BY game_skill_id
            """, (name, f'%{name}%'))
            rows = cur.fetchall()
            if rows:
                for r in rows:
                    print(f"  ✅ {name}: skill_uid={r['skill_uid']}, game_skill_id={r['game_skill_id']}, "
                          f"name={r['name']!r}, category={r['category']}, "
                          f"real={r['is_real_skill']}, container={r['is_effect_container']}")
            else:
                print(f"  ❌ {name}: skills 表中未找到")

        # 2.2 验证指定 game_skill_id 在 game_skill_id_maps 表中的映射
        print(f"\n--- 2.2 game_skill_id_maps 表映射验证 ---")
        print(f"  目标 game_skill_id: {TASK2_MAP_IDS}")
        print()
        for gid in TASK2_MAP_IDS:
            # 查映射表
            cur.execute("""
                SELECT g.game_skill_id, g.local_skill_uid, g.is_player_version,
                       s.name, s.category
                FROM game_skill_id_maps g
                LEFT JOIN skills s ON s.skill_uid = g.local_skill_uid
                WHERE g.game_skill_id = ?
            """, (gid,))
            rows = cur.fetchall()
            if rows:
                for r in rows:
                    print(f"  ✅ {gid}: local_skill_uid={r['local_skill_uid']}, "
                          f"is_player_version={r['is_player_version']}, "
                          f"skill_name={r['name']!r}, category={r['category']}")
            else:
                # 兜底查 skills 表
                cur.execute("""
                    SELECT skill_uid, game_skill_id, name, category
                    FROM skills WHERE game_skill_id = ?
                """, (gid,))
                srow = cur.fetchone()
                if srow:
                    print(f"  ⚠️  {gid}: game_skill_id_maps 表无映射，但 skills 表存在 → "
                          f"skill_uid={srow['skill_uid']}, name={srow['name']!r}")
                else:
                    print(f"  ❌ {gid}: game_skill_id_maps 表和 skills 表均未找到")

        # 2.3 额外：所有重点 ID 的完整状态（任务1 的 KEY_IDS）
        print(f"\n--- 2.3 所有重点关注 ID 的完整状态（含任务1 关注的 7 个 ID）---")
        print(f"  关注 ID 列表: {KEY_IDS}")
        print()
        for kid in KEY_IDS:
            # 查映射表
            cur.execute("""
                SELECT g.local_skill_uid, g.is_player_version, s.name, s.category
                FROM game_skill_id_maps g
                LEFT JOIN skills s ON s.skill_uid = g.local_skill_uid
                WHERE g.game_skill_id = ?
            """, (kid,))
            rows = cur.fetchall()
            if rows:
                for r in rows:
                    print(f"  ✅ {kid}: 映射表 → local_skill_uid={r['local_skill_uid']}, "
                          f"is_player_version={r['is_player_version']}, "
                          f"name={r['name']!r}, category={r['category']}")
            else:
                # 兜底查 skills 表
                cur.execute("""
                    SELECT skill_uid, name, category, is_real_skill, is_effect_container
                    FROM skills WHERE game_skill_id = ?
                """, (kid,))
                srow = cur.fetchone()
                if srow:
                    print(f"  ⚠️  {kid}: 映射表无，skills 表有 → skill_uid={srow['skill_uid']}, "
                          f"name={srow['name']!r}, category={srow['category']}, "
                          f"real={srow['is_real_skill']}, container={srow['is_effect_container']}")
                else:
                    print(f"  ❌ {kid}: 映射表和 skills 表均无记录")

    finally:
        conn.close()


if __name__ == '__main__':
    main()
