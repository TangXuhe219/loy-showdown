#!/usr/bin/env python3
"""协议映射表导出（精灵 / 技能 / 应对变种 / 愿力体系）。

用途：给外部协作方（朋友）一份能直接查的「协议 id → 名字/属性」表。

数据源（按协议权威度排序，禁止各表各造口径，L1-016 / L1-019）：
1. **当前版本 pak 配置** `SKILL_CONF.json`（`RocoDataRows`，本机默认
   `D:/pak_assets/1.112.0.136/config/SKILL_CONF.json`，可用 `--skill-conf` 覆盖）
   —— 游戏自己的技能配置，id 空间与实机帧一致（7140091=应对！斩断、7700006=
   愿力冲击（废弃）均经实机取证），是技能表基底。
2. `assets/seed_data/skills.json`（图鉴技能表 613 条）—— 补充 counter_type /
   连击 / 蓄力 / 迅捷 / 传导等图鉴侧标记。
3. `assets/seed_data/pets.json`（图鉴精灵表 662 形态 / 628 协议 conf）。
4. `assets/seed_data/resonance_magics.json`（共鸣魔法，含愿力强化）。
5. `core/protocol-wire/data/form_conf_seed.json`（form_conf f11 → conf 种子，**非全量**）。

**不要用** `assets/seed_data/skill_id_alias.json` 的 `aliases` 当协议映射：
它混入了旧版 refimpl 数据提取 id 空间（7140090 标「电离爆破」、7010020 标「超维投射」），
与实机帧 / 当前 pak 冲突。本脚本只把它当「实机观测未收录」线索，不取其名字。

输出：`docs/交付/协议映射表_<date>/`（xlsx + csv + README）与同名 `.zip`。

合规：✅ L1-003（导出层纯数据整理，不进 UI）/ L1-016（单点生成，产物勿手改）/
L1-019（未定槽显式标注、不猜）。
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import zipfile
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SEED = REPO / "assets" / "seed_data"
DEFAULT_SKILL_CONF = Path(r"D:/pak_assets/1.112.0.136/config/SKILL_CONF.json")
DEFAULT_PETBASE = Path(r"D:/pak_assets/1.112.0.136/config/PETBASE_CONF.json")

sys.path.insert(0, str(REPO / "tools"))
from protocol.skill_conf_pairs import (  # noqa: E402 —— 先插 sys.path 再导入
    WISH_CORE_MAX,
    WISH_CORE_MIN,
    WISH_COUNTER_MAX,
    WISH_COUNTER_MIN,
    is_skill_row,
    pick_base,
    skill_name_index,
    wish_counter_base,
)

# ---- 枚举解码（2026-11-10 由 pak ↔ 图鉴 573 条交集交叉验证，非猜测）----
# skill_dam_type → 系别（2..20 与 WISH_ELEMENT_BY_DAM_TYPE 完全一致；
# 1 / 21 仅 1~2 条样本且互相矛盾 ⇒ 未定，不猜，L1-019）。
DAM_TYPE_ELEMENT = {
    2: "普通", 3: "草", 4: "火", 5: "水", 6: "光", 8: "地", 9: "冰", 10: "龙",
    11: "电", 12: "毒", 13: "虫", 14: "武", 15: "翼", 16: "萌", 17: "幽",
    18: "恶", 19: "机械", 20: "幻",
}
# Skill_Type：1=伤害技（物理/魔法由 damage_type 分）、2=状态、3=防御。
SKILL_TYPE_CATEGORY = {1: "伤害技", 2: "状态", 3: "防御"}
# damage_type 在 Skill_Type=1 时区分物理/魔法。
DAMAGE_TYPE_CATEGORY = {2: "物理", 3: "魔法"}

COUNTER_TYPE_ZH = {
    "none": "无",
    "counter_attack": "应对攻击",
    "counter_defense": "应对防御",
    "counter_status": "应对状态",
}
LEARN_METHOD_ZH = {"bloodline": "血脉", "skill_stone": "技能石", "level_up": "升级"}
FORM_TYPE_ZH = {"default": "默认", "variant": "变体", "leader": "首领"}

# 愿力冲击：18 系 × 2 形态。dam_type 7 是空槽（官方 7700006 名带「废弃」）。
WISH_DEAD_DAM_TYPE = 7

TAG_RE = re.compile(r"<[^>]*>")


def is_wish_strike(skill_id: int) -> bool:
    """愿力冲击族（核心 7700001..19 / 应对 7700101..19）——伤害按精灵双攻较高者结算。"""
    return WISH_CORE_MIN <= skill_id <= WISH_CORE_MAX or WISH_COUNTER_MIN <= skill_id <= WISH_COUNTER_MAX


def plain(text: str | None) -> str:
    """去掉 desc 里的富文本标签（`<desc_id=1015>应对状态</>` → `应对状态`）。"""
    if not text:
        return ""
    return TAG_RE.sub("", str(text)).replace("\n", " ").strip()


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def pick_base_export(byname: dict[str, list[int]], conf: dict[int, dict], name: str,
                     dex: dict[int, dict], trigger_id: int):
    """图鉴优先的配对包装（排序规则单一实现在 tools/protocol/skill_conf_pairs.py）。"""
    return pick_base(byname, conf, name, trigger_id, preferred=tuple(dex))


def counter_target(base_desc: str, base_skill_type) -> str:
    """应对对象：优先按基础技能描述里的「应对X」；防御技无标记按内置规则应对攻击。"""
    for key, label in (("应对状态", "应对状态技能"), ("应对攻击", "应对攻击技能"), ("应对防御", "应对防御技能")):
        if key in base_desc:
            return label
    if base_skill_type == 3:
        return "应对攻击技能（防御技内置规则）"
    return "未标注"


def skill_fields(row: dict) -> dict:
    """pak 技能行 → 解码后的公共字段。"""
    dam_type = row.get("skill_dam_type")
    stype = row.get("Skill_Type")
    dtype = row.get("damage_type")
    if stype == 3:
        category = "防御"
    elif stype == 2:
        category = "状态"
    elif stype == 1:
        if "双攻更高" in plain(row.get("desc")) or is_wish_strike(row["id"]):
            category = "物理/魔法（按双攻较高者）"
        else:
            category = DAMAGE_TYPE_CATEGORY.get(dtype, "伤害技（物理/魔法未定）")
    else:
        category = "非技能条目"
    params = row.get("dam_para") or []
    base_power = params[0] if params else None
    return {
        "id": row["id"],
        "name": row.get("name", ""),
        "desc": plain(row.get("desc")),
        "dam_type": dam_type,
        "element": DAM_TYPE_ELEMENT.get(dam_type, "未定" if dam_type is not None else ""),
        "category": category,
        "cost": (row.get("energy_cost") or [None])[0],
        "power": base_power,
        "power_params": params,
        "priority": (row.get("skill_priority") - 5) if row.get("skill_priority") is not None else None,
        "cd": (row.get("cd_round") or [None])[0],
        "target_type": row.get("target_type"),
        "blood_limit": row.get("target_blood_limit"),
        "effects": ",".join(str(e.get("effect_id")) for e in (row.get("skill_result") or []) if isinstance(e, dict)),
    }


def build_workbook_data(skill_conf: Path, petbase_conf: Path):
    conf_rows = load_json(skill_conf)["RocoDataRows"]
    conf = {int(k): v for k, v in conf_rows.items()}
    skills = {s["id"]: s for s in load_json(SEED / "skills.json")["skills"]}
    pets = load_json(SEED / "pets.json")["pets"]
    magics = load_json(SEED / "resonance_magics.json")["resonance_magics"]
    types_zh = {t["name_en"]: t["name_zh"] for t in load_json(SEED / "types.json")["types"]}
    seed = load_json(REPO / "core" / "protocol-wire" / "data" / "form_conf_seed.json")

    # ---- 技能集合：Skill_Type ∈ {1,2,3} 才是技能；None 是特性/共鸣/占位条目 ----
    skill_ids = sorted(i for i, r in conf.items() if is_skill_row(r))
    byname = skill_name_index(conf)

    # ---- 应对配对：pak 里名字以「应对！」开头的条目 → 同名基础技能 ----
    # 愿力族按槽位对齐（77001xx → 77000xx），不能按名字挑到 7700001（会丢空槽语义）。
    counter_pairs = []  # (trigger_id, base_id|None)
    for i in skill_ids:
        if not conf[i]["name"].startswith("应对！"):
            continue
        base = wish_counter_base(i, conf)
        if base is not None:
            counter_pairs.append((i, base))
        else:
            counter_pairs.append((i, pick_base_export(byname, conf, conf[i]["name"][3:], skills, i)))
    counter_base_of = {t: b for t, b in counter_pairs}
    plus_one = sum(1 for t, b in counter_pairs if b is not None and t == b + 1)

    # ---- Sheet 1：技能全表 ----
    skill_table = []
    for i in skill_ids:
        row = conf[i]
        f = skill_fields(row)
        dex = skills.get(i)
        is_counter = row["name"].startswith("应对！")
        note = []
        if f["element"] == "未定":
            note.append(f"skill_dam_type={f['dam_type']} 未定")
        if is_counter and counter_base_of.get(i) is None:
            note.append("未找到同名基础技能")
        if "暂时被遮蔽" in f["desc"]:
            note.append("遮蔽技能（类别未揭示）")
        if dex:
            if dex["cost"]["base"] != f["cost"]:
                note.append(f"能耗差异 pak={f['cost']} / 图鉴={dex['cost']['base']}")
            dex_cat = {"physical": "物理", "magical": "魔法", "status": "状态", "defense": "防御"}[dex["category"]]
            if dex_cat != f["category"]:
                note.append(f"类别差异 pak={f['category']} / 图鉴={dex_cat}")
            if f["name"] != dex["name"]:
                note.append(f"名字差异 图鉴={dex['name']}")
        else:
            note.append("图鉴未收录")
        flags = []
        if dex:
            if dex.get("max_hits"):
                flags.append(f"连击{dex['max_hits']}段")
            if dex.get("is_combo"):
                flags.append("连击技")
            if dex.get("is_charge_skill"):
                flags.append("蓄力")
            if dex.get("is_swift"):
                flags.append("迅捷")
            if (dex.get("transmission") or 0) > 0:
                flags.append(f"传导{dex['transmission']}")
            if "打断" in (dex.get("description") or "") or "打断" in f["desc"]:
                flags.append("打断")
        if is_counter and counter_base_of.get(i) is not None:
            base_row = conf[counter_base_of[i]]
            counter_obj = counter_target(plain(base_row.get("desc")), base_row.get("Skill_Type"))
            if counter_obj.startswith("未标注") and is_wish_strike(i):
                counter_obj = "应对状态技能"
        else:
            counter_obj = counter_target(f["desc"], row.get("Skill_Type"))
            if counter_obj.startswith("未标注") and is_wish_strike(i):
                counter_obj = "应对状态技能"
            if counter_obj.startswith("未标注"):
                counter_obj = ""
        skill_table.append([
            i,
            f["name"],
            "应对触发" if is_counter else "主动施放",
            counter_base_of.get(i) if is_counter else None,
            f["element"],
            f["category"],
            f["cost"],
            f["power"],
            ",".join(str(x) for x in f["power_params"]) if len(f["power_params"]) > 1 else None,
            f["priority"],
            f["cd"],
            f["target_type"],
            counter_obj,
            f["desc"],
            "是" if dex else "否",
            dex["cost"]["base"] if dex else None,
            (dex["power"]["value"] if isinstance(dex.get("power"), dict) else None) if dex else None,
            {"physical": "物理", "magical": "魔法", "status": "状态", "defense": "防御"}[dex["category"]] if dex else None,
            COUNTER_TYPE_ZH.get(dex["counter_type"]) if dex else None,
            "/".join(flags),
            "；".join(note),
        ])

    # 图鉴侧独有（pak 未收录，多为新赛季 / 测试 id）——协议可能发到，补行并标来源。
    for i, dex in sorted(skills.items()):
        if i in conf:
            continue
        cat = {"physical": "物理", "magical": "魔法", "status": "状态", "defense": "防御"}[dex["category"]]
        elem = types_zh.get(dex["type"], dex["type"])
        power = dex["power"]["value"] if isinstance(dex.get("power"), dict) else None
        desc = plain(dex.get("description"))
        obj = counter_target(desc, None)
        if obj.startswith("未标注"):
            obj = ""
        skill_table.append([
            i, dex["name"], "主动施放", None, elem, cat,
            dex["cost"]["base"], power, None, dex["priority"], dex["self_cooldown"], None,
            obj, desc,
            "是", dex["cost"]["base"], power, cat,
            COUNTER_TYPE_ZH.get(dex["counter_type"]), None,
            "pak 配置未收录（图鉴侧数据；可能是新赛季技能）",
        ])
    skill_table.sort(key=lambda r: r[0])

    # ---- Sheet 2：应对技能变种 ----
    counter_table = []
    for trigger, base in counter_pairs:
        trow = conf[trigger]
        tf = skill_fields(trow)
        note = []
        if base is None:
            bname, base_desc, target, base_id = trow["name"][3:], "", "未标注（无基础技能）", None
            note.append("pak 中不存在同名基础技能")
        else:
            brow = conf[base]
            bname, base_desc, base_id = brow["name"], plain(brow.get("desc")), base
            target = counter_target(base_desc, brow.get("Skill_Type"))
            if target.startswith("未标注") and is_wish_strike(trigger):
                target = "应对状态技能"
            if is_wish_strike(trigger):
                if base is not None:
                    note.append(f"愿力族按槽位对齐（触发 {trigger} / 核心 {base}）")
            elif trigger != base + 1:
                note.append(f"非 base+1（触发 {trigger} / 基础 {base}）")
            same_name = [x for x in byname.get(bname, []) if not conf[x]["name"].startswith("应对！")]
            if len(same_name) > 1:
                note.append(f"同名基础技能 {len(same_name)} 个（{','.join(map(str, same_name))}），取 {base}")
        if "打断" in tf["desc"]:
            note.append("打断类")
        if tf["name"].endswith("（废弃）") or "废弃" in tf["name"]:
            note.append("官方标废弃")
        if is_wish_strike(trigger) and tf["dam_type"] == WISH_DEAD_DAM_TYPE:
            note.append("空槽（dam_type=7）")
        if trigger not in skills:
            note.append("触发形态图鉴未收录")
        counter_table.append([
            trigger, tf["name"], base_id, bname,
            ("否（按槽位+100）" if is_wish_strike(trigger)
             else ("是" if base_id is not None and trigger == base_id + 1 else "否")),
            target, tf["desc"], base_desc,
            tf["cost"], tf["power"],
            "是" if trigger in skills else "否",
            "；".join(note),
        ])

    # ---- Sheet 3：愿力体系 ----
    wish_table = []
    for m in magics:
        if m["name"] == "愿力强化":
            info = skill_fields(conf[m["skill_id"]]) if m["skill_id"] in conf else None
            wish_table.append([
                m["skill_id"], m["name"], "共鸣魔法", "有效", None, "—",
                None, None, None, "是" if m["skill_id"] in skills else "否",
                f"授予【愿力冲击】，每场{m['max_uses']}次 / 冷却{m['cooldown']}回合",
            ])
    for i in range(WISH_CORE_MIN, WISH_CORE_MAX + 1):
        row = conf.get(i)
        info = skill_fields(row) if row else None
        dead = info and info["dam_type"] == WISH_DEAD_DAM_TYPE
        wish_table.append([
            i, (info["name"] if info else "（pak 无此 id）"),
            "愿力冲击·核心", "未定槽" if dead else "有效",
            info["dam_type"] if info else i - WISH_CORE_MIN + 2,
            info["element"] if info else "",
            info["power"] if info else 80,
            info["cost"] if info else 2,
            info["priority"] if info else 0,
            "是" if i in skills else "否",
            "dam_type=7 空槽，官方名带「废弃」" if dead else "对任意系别血脉授予；能耗固定 2",
        ])
    for i in range(WISH_COUNTER_MIN, WISH_COUNTER_MAX + 1):
        row = conf.get(i)
        info = skill_fields(row) if row else None
        dead = info and info["dam_type"] == WISH_DEAD_DAM_TYPE
        wish_table.append([
            i, (info["name"] if info else "（pak 无此 id）"),
            "应对！愿力冲击", "未定槽" if dead else "有效",
            info["dam_type"] if info else i - WISH_COUNTER_MIN + 2,
            info["element"] if info else "",
            info["power"] if info else 200,
            info["cost"] if info else 2,
            info["priority"] if info else 0,
            "是" if i in skills else "否",
            "dam_type=7 空槽（与核心 7700006 同槽）" if dead else "应对成功形态（威力 200 = 80×2.5）",
        ])

    # ---- Sheet 4：精灵 ----
    # 主表 = PETBASE_CONF（游戏自己的 conf 表，1147 条）∪ 图鉴（628 条 conf）。
    # 图鉴提供系别 / 六维 / 特性描述 / 星级；PETBASE 独有行只给名字 + 种族值 + 特性 id
    # （多为未上线 / NPC / 内部形态，协议万一发到也有名字可查）。
    petbase = {int(k): v for k, v in load_json(petbase_conf)["RocoDataRows"].items()}
    dex_by_conf = {}
    pet_rows, pet_missing, learn_rows = [], [], []
    trait_by_id = {}
    learn_agg = {}
    for pet in pets:
        for form in pet["forms"]:
            trait = form.get("trait") or {}
            if trait.get("id") is not None:
                trait_by_id[trait["id"]] = trait
            conf_id = form.get("game_base_conf_id")
            if conf_id:
                dex_by_conf[conf_id] = (pet, form)
            stats = form.get("base_stats") or {}
            common = [
                pet["name"], form.get("form_name") or "", FORM_TYPE_ZH.get(form.get("form_type"), form.get("form_type")),
                types_zh.get(form.get("primary_type"), form.get("primary_type")),
                types_zh.get(form.get("secondary_type"), form.get("secondary_type")),
                stats.get("hp"), stats.get("attack"), stats.get("magic_attack"),
                stats.get("defense"), stats.get("magic_defense"), stats.get("speed"),
                form.get("stat_total"),
                trait.get("id"), trait.get("name"), plain(trait.get("description")),
                form.get("star_value"), form.get("form_uid"), form.get("pokedex_no"),
                len(form["skills"]),
            ]
            if not conf_id:
                pet_missing.append(common + ["该形态不走协议 conf 下发"])
            for sk in form["skills"]:
                key = (conf_id, sk["skill_id"])
                agg = learn_agg.setdefault(key, {"methods": [], "levels": [], "pet": pet["name"],
                                                "form": form.get("form_name") or ""})
                m = LEARN_METHOD_ZH.get(sk["learn_method"], sk["learn_method"])
                if m not in agg["methods"]:
                    agg["methods"].append(m)
                if sk.get("learn_level") is not None:
                    agg["levels"].append(sk["learn_level"])

    for conf_id in sorted(set(petbase) | set(dex_by_conf)):
        if conf_id in dex_by_conf:
            pet, form = dex_by_conf[conf_id]
            trait = form.get("trait") or {}
            stats = form.get("base_stats") or {}
            pet_rows.append([
                conf_id, pet["name"], form.get("form_name") or "",
                FORM_TYPE_ZH.get(form.get("form_type"), form.get("form_type")),
                types_zh.get(form.get("primary_type"), form.get("primary_type")),
                types_zh.get(form.get("secondary_type"), form.get("secondary_type")),
                stats.get("hp"), stats.get("attack"), stats.get("magic_attack"),
                stats.get("defense"), stats.get("magic_defense"), stats.get("speed"),
                form.get("stat_total"),
                trait.get("id"), trait.get("name"), plain(trait.get("description")),
                form.get("star_value"), form.get("form_uid"), form.get("pokedex_no"),
                len(form["skills"]),
                "图鉴+PETBASE" if conf_id in petbase else "图鉴",
                "",
            ])
        else:
            pb = petbase[conf_id]
            tid = pb.get("pet_feature")
            tr = trait_by_id.get(tid) or {}
            tr_name = tr.get("name")
            tr_desc = plain(tr.get("description"))
            if not tr_name and tid in conf:
                tr_name = conf[tid].get("name")
                tr_desc = tr_desc or plain(conf[tid].get("desc"))
            total = sum(pb.get(k) or 0 for k in (
                "hp_max_race", "phy_attack_race", "spe_attack_race",
                "phy_defence_race", "spe_defence_race", "speed_race"))
            legal = pb.get("legal_petbase")
            pet_rows.append([
                conf_id, pb.get("name"), "", "", "", "",
                pb.get("hp_max_race"), pb.get("phy_attack_race"), pb.get("spe_attack_race"),
                pb.get("phy_defence_race"), pb.get("spe_defence_race"), pb.get("speed_race"),
                total or None,
                tid, tr_name, tr_desc,
                None, None, pb.get("pictorial_book_id"), None,
                "PETBASE配置",
                f"图鉴未收录（游戏配置直出；legal_petbase={legal}）",
            ])
    pet_rows.sort(key=lambda r: r[0])
    pet_missing.sort(key=lambda r: (r[0], r[1]))

    for (conf_id, skill_id), agg in sorted(learn_agg.items(), key=lambda kv: (kv[0][0] or 0, kv[0][1])):
        row = conf.get(skill_id)
        info = skill_fields(row) if row else None
        dex = skills.get(skill_id)
        learn_rows.append([
            conf_id, agg["pet"], agg["form"], skill_id,
            info["name"] if info else (dex["name"] if dex else f"未收录#{skill_id}"),
            "/".join(agg["methods"]),
            min(agg["levels"]) if agg["levels"] else None,
            info["element"] if info else "",
            info["category"] if info else (dex["category"] if dex else ""),
            info["cost"] if info else None,
            info["power"] if info else None,
            "" if info else "该技能 id 不在当前 pak 配置（图鉴侧测试/旧 id）",
        ])

    # ---- Sheet 5：form_conf 种子 ----
    seed_rows = []
    for e in seed["entries"]:
        seed_rows.append([e.get("formConf"), e.get("conf"), e.get("petName"), e.get("formName"), "实测配对"])
    for form_conf, confs in seed["ambiguous"].items():
        for c in confs:
            seed_rows.append([int(form_conf), c, None, None, "共享占位值，不具形态区分度（不可用于判定）"])

    # ---- Sheet 6：特性 ----
    trait_rows = []
    trait_forms = Counter()
    for pet in pets:
        for form in pet["forms"]:
            t = form.get("trait") or {}
            if t.get("id") is not None:
                trait_forms[t["id"]] += 1
    feature_ids = {r.get("pet_feature") for r in petbase.values() if r.get("pet_feature")}
    for tid in sorted(set(trait_by_id) | feature_ids):
        t = trait_by_id.get(tid) or {}
        name = t.get("name")
        desc = plain(t.get("description"))
        source = "图鉴" if name else ""
        if not name:
            row = conf.get(tid)
            if row:
                name = row.get("name")
                desc = desc or plain(row.get("desc"))
                source = "pak配置"
        trait_rows.append([tid, name or "", desc, trait_forms.get(tid, 0), source])

    stats = {
        "pak_rows": len(conf),
        "petbase_rows": len(petbase),
        "skill_rows": len(skill_table),
        "pak_skill_rows": len(skill_ids),
        "dex_only_rows": sum(1 for s in skills if s not in conf),
        "counter_rows": len(counter_pairs),
        "counter_plus_one": plus_one,
        "counter_unmatched": sum(1 for _, b in counter_pairs if b is None),
        "dex_rows": len(skills),
        "dex_overlap": sum(1 for i in skill_ids if i in skills),
        "pet_conf_rows": len(pet_rows),
        "pet_dex_rows": len(dex_by_conf),
        "pet_petbase_only": len(petbase) - len(dex_by_conf),
        "pet_missing_rows": len(pet_missing),
        "learn_rows": len(learn_rows),
        "seed_rows": len(seed["entries"]),
        "seed_ambiguous": sum(len(v) for v in seed["ambiguous"].values()),
        "trait_rows": len(trait_rows),
        "cost_diff": sum(1 for i, s in skills.items() if i in conf and (conf[i].get("energy_cost") or [None])[0] != s["cost"]["base"]),
    }
    return {
        "skill_table": skill_table, "counter_table": counter_table, "wish_table": wish_table,
        "pet_rows": pet_rows, "pet_missing": pet_missing, "learn_rows": learn_rows,
        "seed_rows": seed_rows, "trait_rows": trait_rows, "stats": stats,
    }


SHEETS = [
    # (key, 标题, 表头, 列宽上限索引集合)
    ("pet_rows", "精灵", [
        "协议conf", "精灵名", "形态名", "形态类型", "主系别", "副系别", "生命", "物攻", "魔攻",
        "物防", "魔防", "速度", "种族值总和", "特性ID", "特性名", "特性描述", "星级",
        "形态UID", "图鉴序号", "可学技能数", "来源", "备注",
    ]),
    ("skill_table", "技能_全表", [
        "协议技能ID", "名称", "形态", "归属基础技能ID", "系别", "类别", "能耗", "基础威力",
        "威力附加参数", "优先度", "冷却回合", "目标类型", "应对对象", "描述（纯文本）",
        "图鉴收录", "图鉴能耗", "图鉴威力", "图鉴类别", "图鉴应对类型", "图鉴标记", "备注",
    ]),
    ("counter_table", "应对技能_变种", [
        "应对触发ID", "应对触发名", "基础技能ID", "基础技能名", "是否base+1", "应对对象",
        "应对触发描述（应对成功时的效果）", "基础技能描述", "能耗", "基础威力", "触发形态图鉴收录", "备注",
    ]),
    ("wish_table", "愿力体系", [
        "技能ID", "名称", "类别", "有效性", "skill_dam_type", "系别", "威力", "能耗", "优先度",
        "图鉴收录", "备注",
    ]),
    ("learn_rows", "精灵可学技能", [
        "协议conf", "精灵名", "形态名", "技能ID", "技能名", "学习方式", "最低学习等级",
        "技能系别", "技能类别", "技能能耗", "技能威力", "备注",
    ]),
    ("seed_rows", "形态映射form_conf", [
        "协议form_conf（f11）", "图鉴conf（f12）", "精灵名", "形态名", "备注",
    ]),
    ("pet_missing", "精灵_无协议conf", [
        "精灵名", "形态名", "形态类型", "主系别", "副系别", "生命", "物攻", "魔攻",
        "物防", "魔防", "速度", "种族值总和", "特性ID", "特性名", "特性描述", "星级",
        "形态UID", "图鉴序号", "可学技能数", "备注",
    ]),
    ("trait_rows", "特性", ["特性ID", "名称", "描述", "覆盖形态数", "来源"]),
]


def write_csv(path: Path, headers: list[str], rows: list[list]):
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(headers)
        for r in rows:
            w.writerow(["" if v is None else v for v in r])


def write_xlsx(path: Path, data: dict, readme_lines: list[str]):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "说明"
    head_fill = PatternFill("solid", fgColor="1F3864")
    head_font = Font(bold=True, color="FFFFFF")
    for i, line in enumerate(readme_lines, start=1):
        cell = ws.cell(row=i, column=1, value=line)
        cell.alignment = Alignment(vertical="top", wrap_text=False)
        if i <= 2:
            cell.font = Font(bold=True, size=14 if i == 1 else 11)
    ws.column_dimensions["A"].width = 120

    for key, title, headers in SHEETS:
        rows = data[key]
        sh = wb.create_sheet(title)
        sh.append(headers)
        for c in range(1, len(headers) + 1):
            cell = sh.cell(row=1, column=c)
            cell.fill = head_fill
            cell.font = head_font
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        for r in rows:
            sh.append(["" if v is None else v for v in r])
        sh.freeze_panes = "A2"
        sh.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{len(rows) + 1}"
        # 列宽：按表头与前 200 行内容估算，描述列封顶 80。
        for idx, h in enumerate(headers, start=1):
            longest = len(str(h))
            for r in rows[:200]:
                v = r[idx - 1]
                if v is not None:
                    longest = max(longest, min(len(str(v)), 60))
            width = min(max(8, longest * 1.6 + 2), 80 if "描述" in h else 42)
            sh.column_dimensions[get_column_letter(idx)].width = width
        # 长文本列自动换行
        for idx, h in enumerate(headers, start=1):
            if "描述" in h:
                for r in range(2, len(rows) + 2):
                    sh.cell(row=r, column=idx).alignment = Alignment(vertical="top", wrap_text=True)
    wb.save(path)


def build_readme(stats: dict, skill_conf: Path) -> list[str]:
    return [
        "协议映射表 · 精灵 / 技能 / 应对变种 / 愿力体系",
        f"生成日期：{date.today().isoformat()}　｜　技能基底：{skill_conf.name}（pak 配置，{stats['pak_rows']} 条）",
        "",
        "一、协议里怎么查",
        "　1. 精灵身份：creature f15 / 0x132c f12 = conf →「精灵」sheet 的「协议conf」。",
        "　　 另一路 form_conf（creature .2 / 0x132c f11）是形态级配置 id，只有部分能落到 conf，见「形态映射form_conf」。",
        "　2. 技能身份：携带技能 = creature f12（PetSkillInfo.skill_data[].id）；动态技能栏 = state f8/f73 内 f39。",
        "　3. 协议只下发技能 id，不下发名字；名字必须查本表。",
        "　4. 应对成功时协议下发的是「应对触发形态」id（名字带「应对！」前缀），不是基础技能 id。",
        "",
        "二、Sheet 说明",
        f"　· 精灵：{stats['pet_conf_rows']} 行 = 图鉴 {stats['pet_dex_rows']} 条 conf + 游戏配置独有 {stats['pet_petbase_only']} 条"
        "（「来源」列区分；PETBASE 独有行只有名字/种族值/特性 id，多为未上线或 NPC 形态）",
        f"　· 技能_全表：{stats['skill_rows']} 行（pak 配置 {stats['pak_skill_rows']} 条 Skill_Type=1/2/3 技能"
        f" + 图鉴独有 {stats['dex_only_rows']} 条，含应对触发形态）",
        f"　· 应对技能_变种：{stats['counter_rows']} 行（pak 中所有「应对！X」→ 基础技能 X 的配对）",
        "　· 愿力体系：愿力强化 + 愿力冲击 18 系 ×2 形态（核心 / 应对！）",
        f"　· 精灵可学技能：{stats['learn_rows']} 行（conf → 技能 id / 学习方式；血脉 / 技能石 / 升级）",
        f"　· 形态映射form_conf：{stats['seed_rows']} 条实测配对 + {stats['seed_ambiguous']} 条共享占位值",
        f"　· 精灵_无协议conf：{stats['pet_missing_rows']} 个形态不走 conf 下发（图鉴形态名）",
        f"　· 特性：{stats['trait_rows']} 条（特性 id → 名字 / 描述）",
        "",
        "三、口径与坑（重要）",
        f"　1. 应对触发 id ≠ 一律 base+1：{stats['counter_rows']} 对里有 {stats['counter_rows'] - stats['counter_plus_one']} 对不是 +1，"
        "其余按名字配对（例：7140350「应对！驱赶」→ 7140340「驱赶」）。禁止用 id+1 推，必须查「应对技能_变种」。",
        "　2. 图鉴 skill 表的 counter_damage_multiplier / counter_power_bonus / counter_hit_multiplier / "
        "counter_hit_override 全库为默认值（613/613），不能当应对效果数据用；应对成功效果看描述 / 效果 id。",
        f"　3. 能耗：pak 与图鉴有 {stats['cost_diff']} 条不一致，两列并列；以游戏内（pak）为准。",
        "　4. 图鉴的 is_interrupt 全为 false，打断信息只在描述里（含「打断」字样共 8 条，已在「图鉴标记」标出）。",
        "　5. 愿力冲击是 18 系 ×2 形态 = 36 条有效；id 段 7700001..19 / 7700101..19 各多出 1 个空槽"
        "（dam_type=7：7700006 官方名带「废弃」，7700106 同槽未定）。",
        "　6. form_conf（f11）种子只有实测 32 条，且 1007 / 20000000 是多只共用占位值，不可用于形态判定。",
        "　7. 技能名以当前 pak 为准；仓库别名表已于 2026-11-10 改为「官方名接管」"
        "（旧 refimpl 数据提取 id 空间停用，CORR-BATTLE-068），本表与客户端显示同源。",
        "　8. pak 配置里部分名字本身是官方占位 / 未定稿（数据债已登记），显示应原样保留、不要自行改名。",
        "　9. 目标类型（target_type）、目标血脉限制（target_blood_limit）保留原始值，语义未逐值取证，不要按直觉解释。",
        "　10. 精灵表覆盖本 pak 的 PETBASE 全部 conf（例：3804 / 3811 这类 id 在当前 pak 的 PETBASE 里就查不到，"
        "属游戏配置缺失，不是本表漏项；查不到时按 id 原样显示，禁止猜名）。",
        "",
        "四、字段解码依据（2026-11-10 由 pak 与图鉴 {n} 条交集交叉验证）".format(n=stats["dex_overlap"]),
        "　· Skill_Type：1=伤害技（damage_type 2=物理 / 3=魔法）、2=状态、3=防御",
        "　· skill_dam_type：系别 id，2..20 与图鉴 18 系一一对应；1 / 21 未与图鉴对齐（该段多为系统 / 通用技能，"
        "如聚能 / 逃跑 / 首领形态），标「未定」并保留原值，不猜",
        "　· skill_priority：实际优先度 = 配置值 - 5（5→0、6→+1、4→-1）",
        "　· energy_cost[0] = 能耗；dam_para[0] = 基础威力（后续值为条件变体参数，未解码，原样保留）",
        "　· cd_round[0] = 冷却回合；99 = 配置特殊值（多为被动 / 不可用），原样保留",
        "",
        "五、重新生成",
        "　python tools/export/protocol_mapping_export.py --skill-conf <SKILL_CONF.json> --petbase <PETBASE_CONF.json>",
        "　（产物目录 docs/交付/协议映射表_<日期>/，本表为生成物，禁止手改）",
    ]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--skill-conf", type=Path, default=DEFAULT_SKILL_CONF)
    ap.add_argument("--petbase", type=Path, default=DEFAULT_PETBASE)
    ap.add_argument("--out", type=Path, default=None)
    args = ap.parse_args()

    for label, path in (("pak 技能配置", args.skill_conf), ("pak 精灵配置 PETBASE", args.petbase)):
        if not path.exists():
            raise SystemExit(f"找不到{label}：{path}（用对应参数指定）")

    data = build_workbook_data(args.skill_conf, args.petbase)
    out_dir = args.out or (REPO / "docs" / "交付" / f"协议映射表_{date.today():%Y%m%d}")
    csv_dir = out_dir / "csv"
    csv_dir.mkdir(parents=True, exist_ok=True)

    readme = build_readme(data["stats"], args.skill_conf)
    (out_dir / "README_先看我.md").write_text("\n".join(readme) + "\n", encoding="utf-8")
    write_xlsx(out_dir / "协议映射表.xlsx", data, readme)

    csv_names = {
        "pet_rows": "01_精灵.csv",
        "skill_table": "02_技能_全表.csv",
        "counter_table": "03_应对技能_变种.csv",
        "wish_table": "04_愿力体系.csv",
        "learn_rows": "05_精灵可学技能.csv",
        "seed_rows": "06_形态映射form_conf.csv",
        "pet_missing": "07_精灵_无协议conf.csv",
        "trait_rows": "08_特性.csv",
    }
    for key, title, headers in SHEETS:
        write_csv(csv_dir / csv_names[key], headers, data[key])

    zip_path = out_dir.with_suffix(".zip")
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(out_dir.rglob("*")):
            if p.is_file():
                zf.write(p, p.relative_to(out_dir.parent))

    print(f"[OK] 目录：{out_dir}")
    print(f"[OK] 压缩包：{zip_path}")
    for k, v in data["stats"].items():
        print(f"     {k} = {v}")


if __name__ == "__main__":
    main()
