"""一次性脚本：解码阵容码并查询本地数据库映射为可读名称。

仅供当前任务调试使用，不纳入正式工具链。
源逻辑：lib/models/lineup_code.dart 的 decodeLineupCode / decodeFilledBase64。
"""
from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

# ── 自定义 Base64 编解码（与 lineup_code.dart 完全一致） ──────────────
_BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"


def _restore_chars(s: str) -> str:
    return s.replace("-", "+").replace("_", "/")


def decode_filled_base64(encoded: str) -> int:
    """对应 lineup_code.dart 的 decodeFilledBase64。"""
    restored = _restore_chars(encoded)
    # 去除尾部 ~
    while restored.endswith("~"):
        restored = restored[:-1]
    num = 0
    for ch in restored:
        pos = _BASE64_CHARS.find(ch)
        if pos < 0:
            raise ValueError(f"阵容码含非法字符: '{ch}'")  # ADR-063 D7：拒绝静默 0
        num = num * 64 + pos
    return num


# ── 性格 ID → 名称（与 lineup_code.dart natureIdToName 一致） ─────────
NATURE_ID_TO_NAME = {
    1: "大胆", 2: "固执", 3: "调皮", 4: "勇敢", 5: "逞强",
    6: "稳重", 7: "天真", 8: "懒散", 9: "悠闲", 10: "坦率",
    11: "聪明", 12: "专注", 13: "偏执", 14: "冷静", 15: "理性",
    16: "警惕", 17: "温顺", 18: "害羞", 19: "慎重", 20: "焦虑",
    21: "胆小", 22: "急躁", 23: "开朗", 24: "莽撞", 25: "热情",
    26: "沉默", 27: "忧郁", 28: "平和", 29: "粗心", 30: "踏实",
}

# ── 性格 ID → (posAttr, negAttr)（与 natureIdToModifier 一致） ────────
NATURE_ID_TO_MODIFIER = {
    1: ("attack", "defense"), 2: ("attack", "magicAttack"), 3: ("attack", "magicDefense"),
    4: ("attack", "speed"), 5: ("attack", "hp"),
    6: ("defense", "attack"), 7: ("defense", "magicAttack"), 8: ("defense", "magicDefense"),
    9: ("defense", "speed"), 10: ("defense", "hp"),
    11: ("magicAttack", "attack"), 12: ("magicAttack", "defense"), 13: ("magicAttack", "magicDefense"),
    14: ("magicAttack", "speed"), 15: ("magicAttack", "hp"),
    16: ("magicDefense", "attack"), 17: ("magicDefense", "defense"), 18: ("magicDefense", "magicAttack"),
    19: ("magicDefense", "speed"), 20: ("magicDefense", "hp"),
    21: ("speed", "attack"), 22: ("speed", "defense"), 23: ("speed", "magicAttack"),
    24: ("speed", "magicDefense"), 25: ("speed", "hp"),
    26: ("hp", "attack"), 27: ("hp", "defense"), 28: ("hp", "magicAttack"),
    29: ("hp", "magicDefense"), 30: ("hp", "speed"),
}

# ── 血脉 ID → 中文名（与 _bloodIdToElementType 对应） ─────────────────
BLOOD_ID_TO_NAME = {
    0: "无(默认)", 1: "普通(默认)",
    2: "草系血脉", 3: "火系血脉", 4: "水系血脉", 5: "光系血脉",
    6: "地系血脉", 7: "冰系血脉", 8: "龙系血脉", 9: "电系血脉",
    10: "毒系血脉", 11: "虫系血脉", 12: "格斗血脉", 13: "翼系血脉",
    14: "萌系血脉", 15: "幽系血脉", 16: "恶系血脉", 17: "机械血脉",
    18: "幻系血脉", 19: "首领血脉",
}

# ── 属性类型 ID → 中文名（PERCENT 用于 IV，非 PERCENT 用于 posAttr/negAttr） ─
ATTR_TYPE_TO_NAME = {
    1: "生命", 2: "物攻", 3: "魔攻", 4: "物防", 5: "魔防", 6: "速度",
    79: "生命%", 80: "物攻%", 81: "魔攻%", 82: "物防%", 83: "魔防%", 84: "速度%",
}

# ── 共鸣魔法 ID → 名称 ──────────────────────────────────────────────
MAGIC_ID_TO_NAME = {
    104002: "愿力强化",
    104007: "进化之力",
}

STAT_KEY_TO_CN = {
    "hp": "生命", "attack": "物攻", "magicAttack": "魔攻",
    "defense": "物防", "magicDefense": "魔防", "speed": "速度",
}

# ── 非PERCENT属性类型 → StatKey（与 lineup_code.dart nonPercentAttributeTypeToStatName 一致） ─
NON_PERCENT_ATTR_TO_STAT = {
    1: "hp", 2: "attack", 3: "magicAttack",
    4: "defense", 5: "magicDefense", 6: "speed",
}

# ── StatKey 对 → 性格ID/名（natureModifierToId 的反向查表） ──────────
MODIFIER_TO_NATURE_ID = {
    (v, k): nid for nid, (v, k) in NATURE_ID_TO_MODIFIER.items()
}


def resolve_effective_nature(nature_id: int, pos_attr: int, neg_attr: int) -> tuple[int, str]:
    """与修复后的 _findNatureByStats 逻辑一致（对齐游戏 Lua 源码）。

    步骤：
    1. 从 natureId 查原始性格的 (posStat, negStat) 作为默认值
    2. posAttr 非零时覆盖 posStat
    3. negAttr 非零时覆盖 negStat
    4. 用最终的 (posStat, negStat) 反查性格 ID/名
    """
    pos_stat = None
    neg_stat = None
    if nature_id > 0:
        mod = NATURE_ID_TO_MODIFIER.get(nature_id)
        if mod:
            pos_stat, neg_stat = mod
    if pos_attr != 0:
        pos_stat = NON_PERCENT_ATTR_TO_STAT.get(pos_attr)
    if neg_attr != 0:
        neg_stat = NON_PERCENT_ATTR_TO_STAT.get(neg_attr)
    if pos_stat and neg_stat:
        nid = MODIFIER_TO_NATURE_ID.get((pos_stat, neg_stat))
        if nid:
            return nid, NATURE_ID_TO_NAME[nid]
    return 0, "<无法匹配>"


def decode_lineup(encoded_str: str) -> dict | None:
    """对应 lineup_code.dart 的 decodeLineupCode。"""
    # 过滤注释行和空行
    lines = []
    for line in encoded_str.split("\n"):
        t = line.strip()
        if t and not t.startswith("#"):
            lines.append(t)
    s = "".join(lines)
    if not s:
        return None

    version_length = 2
    pet_num_mode = 1

    if len(s) < version_length + pet_num_mode:
        return None
    pet_num = decode_filled_base64(s[version_length:version_length + pet_num_mode])
    if pet_num <= 0 or pet_num > 6:
        return None

    pet_data_length = 35 * pet_num
    magic_id_length = 4
    team_type_length = 1
    attr_data_length = 4 * pet_num
    expected_length = version_length + pet_num_mode + pet_data_length + magic_id_length + team_type_length + attr_data_length
    expected_length2 = expected_length - 117  # 3v3 模式

    if len(s) != expected_length and len(s) != expected_length2:
        return None

    actual_pet_data_length = pet_data_length
    actual_pet_num = pet_num
    if len(s) == expected_length2:
        actual_pet_data_length = 105
        actual_pet_num = 3

    pet_data_str = s[version_length + pet_num_mode: version_length + pet_num_mode + actual_pet_data_length]
    magic_id_str = s[version_length + pet_num_mode + actual_pet_data_length:
                     version_length + pet_num_mode + actual_pet_data_length + magic_id_length]
    team_type_str = s[version_length + pet_num_mode + actual_pet_data_length + magic_id_length:
                      version_length + pet_num_mode + actual_pet_data_length + magic_id_length + team_type_length]
    attr_data_str = s[version_length + pet_num_mode + actual_pet_data_length + magic_id_length + team_type_length:]

    magic_id = None if magic_id_str == "0000" else decode_filled_base64(magic_id_str)
    team_type = decode_filled_base64(team_type_str)
    version = decode_filled_base64(s[:version_length])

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
        "_raw_length": len(s),
        "_expected_length": expected_length,
        "_expected_length2": expected_length2,
        "_actual_pet_num": actual_pet_num,
    }


def _decode_pet(pet_str: str, attr_str: str) -> dict:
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


def query_db(db_path: Path, base_conf_id: int, skill_ids: list[int]) -> tuple[str | None, list[str]]:
    """查询本地数据库，返回 (pet_name, [skill_name, ...])。

    查询策略：
    - 精灵名：优先通过 game_pet_id_maps 反查；失败则按 pokedex_no 兜底
    - 技能名：优先 game_skill_id_maps JOIN；失败则直接按 skills.game_skill_id 兜底
    （game_skill_id_maps 表当前不完整，部分技能仅在 skills 表中存在）
    """
    conn = sqlite3.connect(str(db_path))
    try:
        cur = conn.cursor()
        # 1. 查精灵名：优先 game_pet_id_maps，失败则无法定位（baseConfId 是游戏侧 ID）
        cur.execute("""
            SELECT pf.pet_name, pf.form_name, pf.pokedex_no
            FROM game_pet_id_maps g
            JOIN pet_forms pf ON pf.form_uid = g.local_pet_form_uid
            WHERE g.game_base_conf_id = ?
            ORDER BY g.is_player_version DESC
            LIMIT 1
        """, (base_conf_id,))
        row = cur.fetchone()
        pet_name = row[0] if row else None
        form_name = row[1] if row else None
        pokedex_no = row[2] if row else None

        skill_names = []
        for sid in skill_ids:
            if sid == 0:
                skill_names.append("(空槽位)")
                continue
            # 优先走映射表
            cur.execute("""
                SELECT s.name
                FROM game_skill_id_maps g
                JOIN skills s ON s.skill_uid = g.local_skill_uid
                WHERE g.game_skill_id = ?
                ORDER BY g.is_player_version DESC
                LIMIT 1
            """, (sid,))
            srow = cur.fetchone()
            if srow is None:
                # 兜底：直接按 skills.game_skill_id 查（映射表不完整时）
                cur.execute("SELECT name FROM skills WHERE game_skill_id = ?", (sid,))
                srow = cur.fetchone()
            skill_names.append(srow[0] if srow else f"<未找到 skill_id={sid}>")

        display = pet_name
        if pet_name and form_name:
            display = f"{pet_name}({form_name})"
        return display, skill_names, pokedex_no
    finally:
        conn.close()


def main():
    db_path = Path("D:/VScodeWorkspace/loy_showdown/.dev_data/loy_showdown.sqlite")
    if not db_path.exists():
        print(f"ERROR: 数据库文件不存在: {db_path}", file=sys.stderr)
        sys.exit(1)

    # 用户提供的目标阵容码（已剥离 # 注释行）
    code = (
        "B~Gv6~~~P~Y~BPBRBUbWh6~bKTk~bKTu~bWjA~ww~~~G~a~BSBPBTa5QU~a5Ow~bKVw~a5Pi~xf~~~"
        "J~C~BQBPBTayI2~ayBM~bMwm~bAjC~xU~~~"
        "E~c~BSBPBTbKVw~ayDs~bKTa~ax_o~w8~~~"
        "L~W~BRBTBUbKTk~ayDs~ayIs~ayE8~55~~~"
        "K~W~BPBRBUbKT4~a7r8~bAls~bAkm~ZZC~"
        "FA~C~A~A~A~G~A~A~A~C~A~C~"
    )

    print("=" * 70)
    print("原始阵容码（已剥离注释）")
    print("=" * 70)
    print(code)
    print(f"长度: {len(code)}")
    print()

    result = decode_lineup(code)
    if result is None:
        print("ERROR: 阵容码格式无效", file=sys.stderr)
        sys.exit(1)

    print("=" * 70)
    print("解码结构信息")
    print("=" * 70)
    print(f"  版本号       : {result['version']}")
    print(f"  宠物数量     : {result['petNum']} (实际槽位数: {result['_actual_pet_num']})")
    print(f"  队伍类型     : {result['teamType']}")
    print(f"  共鸣魔法 ID  : {result['magicId']} → {MAGIC_ID_TO_NAME.get(result['magicId'], '<未识别>')}")
    print(f"  原始长度     : {result['_raw_length']} (6v6 期望={result['_expected_length']}, 3v3 期望={result['_expected_length2']})")
    print()

    print("=" * 70)
    print("逐只精灵解码详情")
    print("=" * 70)
    for idx, pet in enumerate(result["pets"], 1):
        display, skill_names, pokedex_no = query_db(db_path, pet["baseConfId"], pet["skillIds"])
        nature_name = NATURE_ID_TO_NAME.get(pet["natureId"], f"<未知 natureId={pet['natureId']}>")
        nature_mod = NATURE_ID_TO_MODIFIER.get(pet["natureId"], ("?", "?"))
        blood_name = BLOOD_ID_TO_NAME.get(pet["bloodId"], f"<未知 bloodId={pet['bloodId']}>")
        pos_attr_name = ATTR_TYPE_TO_NAME.get(pet["posAttrType"], f"<id={pet['posAttrType']}>")
        neg_attr_name = ATTR_TYPE_TO_NAME.get(pet["negAttrType"], f"<id={pet['negAttrType']}>")
        iv_attr_names = [ATTR_TYPE_TO_NAME.get(a, f"<id={a}>") for a in pet["ivAttributes"]]

        print(f"\n【{idx}号位】 {display or '<数据库未找到>'}"
              + (f"  (图鉴号 {pokedex_no})" if pokedex_no else ""))
        print(f"  baseConfId  : {pet['baseConfId']}")
        print(f"  血脉        : {blood_name}  (bloodId={pet['bloodId']})")

        # 原始性格（阵容码 natureId 字段，精灵创建时随机的性格）
        print(f"  原始性格    : {nature_name}  (natureId={pet['natureId']})")
        print(f"    └ 原始修正: +{STAT_KEY_TO_CN.get(nature_mod[0], nature_mod[0])} / -{STAT_KEY_TO_CN.get(nature_mod[1], nature_mod[1])}")
        print(f"    └ posAttr : {pos_attr_name} (type={pet['posAttrType']})"
              + ("  [未修改]" if pet['posAttrType'] == 0 else "  [道具修改]"))
        print(f"    └ negAttr : {neg_attr_name} (type={pet['negAttrType']})"
              + ("  [未修改]" if pet['negAttrType'] == 0 else "  [道具修改]"))

        # 实际性格（修复后的 _findNatureByStats 推导结果，与游戏内显示一致）
        eff_nid, eff_name = resolve_effective_nature(pet["natureId"], pet["posAttrType"], pet["negAttrType"])
        changed = "← 道具修改" if eff_nid != pet["natureId"] else "(与原始一致)"
        print(f"  ▶ 实际性格  : {eff_name}  (natureId={eff_nid})  {changed}")
        print(f"  IV 加点     : {iv_attr_names}  (raw={pet['ivAttributes']})")
        print(f"  技能 ID     : {pet['skillIds']}")
        for j, (sid, sname) in enumerate(zip(pet["skillIds"], skill_names), 1):
            print(f"    技能{j}    : {sname}  (game_skill_id={sid})")
        print(f"  原始35字符  : {pet['_raw_pet']}")
        print(f"  原始4字符   : {pet['_raw_attr']}")

    # 输出本地性格加减表
    print()
    print("=" * 70)
    print("本地性格加减表（来源：lib/models/pet_nature.dart + lib/models/lineup_code.dart）")
    print("=" * 70)
    print(f"{'ID':<4}{'性格':<8}{'+属性':<10}{'-属性':<10}")
    print("-" * 36)
    for nid in range(1, 31):
        name = NATURE_ID_TO_NAME[nid]
        pos, neg = NATURE_ID_TO_MODIFIER[nid]
        print(f"{nid:<4}{name:<8}{STAT_KEY_TO_CN[pos]:<10}{STAT_KEY_TO_CN[neg]:<10}")


if __name__ == "__main__":
    main()
