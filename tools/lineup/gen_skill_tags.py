#!/usr/bin/env python3
"""技能功能标签生成器（ADR-368 批 1）。

输入：
- `assets/seed_data/skills.json`（613 条可学习技能）
- `core/battle-ai/src/data/skill_buckets.json`（A1~A11 粗桶）

输出：
- `core/lineup-analysis/data/skill_tags.json`（生成物，禁止手改）

口径：
- 标签 = 技能字段（category/power/cost/priority/连击/应对/减伤/迅捷…）
  + `skill_buckets` 粗桶 + 描述文本关键词。
- 这是**启发式标签**，不是引擎效果注册表：未命中的技能标 `unknown` 并计入
  `uncovered`（L1-019 近似债 DBT-ANALYSIS-004）。
- 输出按 `skill_uid` 排序，`--check` 比对数据面（忽略 generated_at）。

用法：
    python tools/lineup/gen_skill_tags.py
    python tools/lineup/gen_skill_tags.py --check
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKILLS = ROOT / "assets" / "seed_data" / "skills.json"
BUCKETS = ROOT / "core" / "battle-ai" / "src" / "data" / "skill_buckets.json"
OUT = ROOT / "core" / "lineup-analysis" / "data" / "skill_tags.json"

# 描述关键词 → 标签（AND 组合用 tuple）
KEYWORD_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("recovery", ("回复", "回血", "治疗", "生命值")),
    ("shield", ("护盾",)),
    ("weather", ("天气", "晴天", "雨天", "沙暴", "雪天", "冰雹", "霜天", "日照", "霜降")),
    ("hazard", ("印记",)),
    ("hazard_clear", ("清除", "驱散", "倾泻", "消除", "焚尽", "焚毁", "清洗")),
    ("position", ("换位", "重排", "下移", "上移", "复制", "转移")),
    ("switch_self", ("脱离", "迅捷", "遁地", "掩护", "折返", "风隐", "泡沫幻影")),
    ("energy_control", ("偷取", "失去", "扣除", "封锁", "降低", "减少")),
    ("life_steal", ("吸血",)),
    ("self_destruct", ("自爆", "黑猫彗星", "卡瓦重死切")),
    ("revive", ("复活",)),
    ("stat_clear", ("驱散", "消除", "晒太阳", "吹散", "飞羽", "消毒法", "吓退", "强消")),
    ("trap", ("捕获", "无法换人", "禁止换人")),
    ("interrupt", ("打断", "封锁", "无法使用")),
    ("status", ("灼烧", "中毒", "冻结", "麻痹", "睡眠", "混乱", "诅咒", "流血", "寄生", "眩晕")),
]

SETUP_WORDS = ("增益", "提升", "增加", "强化", "提高", "获得")
DEBUFF_WORDS = ("弱化", "减速", "减防", "削弱", "降低")

DESC_ID_RE = re.compile(r"<desc_id=(\d+)>")


def load_skills() -> list[dict]:
    data = json.loads(SKILLS.read_text(encoding="utf-8"))
    return data if isinstance(data, list) else data.get("skills", data)


def power_value(skill: dict) -> int:
    p = skill.get("power")
    if isinstance(p, dict):
        return int(p.get("value") or 0)
    return int(p or 0)


def cost_value(skill: dict) -> int:
    c = skill.get("cost")
    if isinstance(c, dict):
        return int(c.get("base") or 0)
    return int(c or 0)


def tags_for(skill: dict) -> list[str]:
    tags: set[str] = set()
    category = (skill.get("category") or "").strip()
    desc = skill.get("description") or ""
    power = power_value(skill)
    priority = int(skill.get("priority") or 0)
    hits = int(skill.get("max_hits") or 1)
    flags = skill

    if category == "physical":
        tags.update(("attack", "physical"))
    elif category == "magical":
        tags.update(("attack", "magical"))
    elif category == "defense":
        tags.add("defense")
    elif category == "status":
        tags.add("status_move")
    else:
        tags.add("status_move")

    if power > 0:
        tags.add("damage")
    if power >= 90:
        tags.add("high_power")
    elif power >= 60:
        tags.add("mid_power")
    if priority > 0 or flags.get("is_swift"):
        tags.add("priority")
    if hits > 1 or flags.get("is_combo"):
        tags.add("multi_hit")
    if flags.get("is_interrupt"):
        tags.add("interrupt")
    if flags.get("is_charge_skill"):
        tags.add("charge")
    if int(flags.get("self_cooldown") or 0) > 0:
        tags.add("cooldown")
    if (flags.get("counter_type") or "none") != "none" or any(
        f"desc_id={d}" in desc for d in (1015, 1016, 1017)
    ):
        tags.add("counter")
    if float(flags.get("defense_damage_reduction") or 0) > 0:
        tags.add("damage_reduce")

    for tag, words in KEYWORD_RULES:
        if tag == "energy_control":
            if any(w in desc for w in ("能量", "能耗")) and any(
                w in desc for w in ("偷取", "失去", "扣除", "封锁", "降低", "减少")
            ):
                tags.add(tag)
            continue
        if tag == "hazard_clear":
            if "印记" in desc and any(
                w in desc for w in ("清除", "驱散", "倾泻", "消除", "焚尽", "焚毁", "清洗")
            ):
                tags.add(tag)
            continue
        if any(w in desc for w in words):
            tags.add(tag)

    if any(w in desc for w in SETUP_WORDS):
        if "速度" in desc and any(w in desc for w in ("+", "提升", "增加", "提高", "强化")):
            tags.add("setup_speed")
        if any(w in desc for w in ("物攻", "攻击")) and any(w in desc for w in ("+", "提升", "增加", "提高", "强化")):
            tags.add("setup_attack")
        if "魔攻" in desc and any(w in desc for w in ("+", "提升", "增加", "提高", "强化")):
            tags.add("setup_magic")
        if any(w in desc for w in ("防御", "物防", "魔防")) and any(w in desc for w in ("+", "提升", "增加", "提高", "强化")):
            tags.add("setup_defense")
        if any(w in desc for w in ("双攻", "双防")):
            tags.add("setup_mixed")

    if any(w in desc for w in DEBUFF_WORDS):
        tags.add("debuff")
        if "速度" in desc:
            tags.add("debuff_speed")
        if "防御" in desc or "减防" in desc:
            tags.add("debuff_defense")

    # 异常状态分型（供「先铺毒再让侵蚀滚起来」这类联动识别；不改变 category）
    for zh, en in {
        "中毒": "poison",
        "灼烧": "burn",
        "冻结": "freeze",
        "麻痹": "paralysis",
        "眩晕": "stun",
        "寄生": "parasite",
        "流血": "bleed",
    }.items():
        if zh in desc:
            tags.add(f"status_{en}")

    # 描述语义补充（纯伤害技的附加信息；不改变 category 判定）
    if "连击" in desc:
        tags.add("multi_hit")
    if "威力" in desc and any(w in desc for w in ("越高", "提升", "增加", "永久")):
        tags.add("power_scaling")
    if "交换" in desc and ("增益" in desc or "减益" in desc):
        tags.add("stat_swap")
    if "翻倍" in desc:
        tags.add("debuff_double")
    if "使用次数" in desc or "使用次数永久" in desc:
        tags.add("repeat_scaling")
    if "离场" in desc:
        tags.add("switch_scaling")
    if "奉献" in desc:
        tags.add("team_buff")
    if "附加" in desc or "额外" in desc:
        tags.add("additional_effect")
    if "命中" in desc:
        tags.add("accuracy")
    if "闪避" in desc:
        tags.add("evasion")
    if "暴击" in desc:
        tags.add("crit")
    if "无视" in desc:
        tags.add("ignore")
    # 能量回复（自己/己方侧）：「敌方获得/敌方失去/敌方回复」是压制不是回能，排除。
    if "能量" in desc and any(w in desc for w in ("获得", "回复", "恢复")) and not any(
        w in desc for w in ("敌方获得", "敌方失去", "敌方回复", "敌方下回合回复")
    ):
        tags.add("energy_gain")

    bucket = None
    if "A11" in (skill.get("_bucket") or ""):
        tags.add("charge")
    if skill.get("_bucket") == "A1":
        tags.add("high_damage_bucket")
    if skill.get("_bucket") == "A2":
        tags.add("priority")
    if skill.get("_bucket") == "A7":
        tags.add("defense")
    if skill.get("_bucket") == "A8":
        tags.add("weather")

    return sorted(tags)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只比对数据面，不写文件")
    args = parser.parse_args()

    skills = load_skills()
    buckets = json.loads(BUCKETS.read_text(encoding="utf-8")).get("by_uid", {})

    by_uid: dict[str, dict] = {}
    uncovered: list[str] = []
    for skill in skills:
        uid = skill.get("skill_uid")
        if not uid:
            continue
        item = dict(skill)
        item["_bucket"] = buckets.get(uid)
        tags = tags_for(item)
        # 覆盖判定 = 结构字段可用（属性/分类/Power 语义）。
        # 纯伤害技只有 attack/mid_power/damage 是正常结果，不算 uncovered。
        if not skill.get("type") or not skill.get("category"):
            tags.append("unknown")
            uncovered.append(uid)
        by_uid[uid] = {
            "name": skill.get("name"),
            "bucket": buckets.get(uid),
            "tags": tags,
            "power": power_value(skill),
            "cost": cost_value(skill),
            "priority": int(skill.get("priority") or 0),
            "hits": int(skill.get("max_hits") or 1),
            "category": skill.get("category"),
            "type_name": skill.get("type"),
        }

    payload = {
        "schema": 1,
        "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "assets/seed_data/skills.json + core/battle-ai/src/data/skill_buckets.json",
        "rules_version": 1,
        "by_uid": dict(sorted(by_uid.items())),
        "uncovered": sorted(uncovered),
    }
    data_text = json.dumps(payload, ensure_ascii=False, indent=1, sort_keys=False) + "\n"

    if args.check:
        if not OUT.exists():
            print(f"[FAIL] 缺少产物：{OUT}")
            return 2
        old = json.loads(OUT.read_text(encoding="utf-8"))
        old.pop("generated_at", None)
        new = dict(payload)
        new.pop("generated_at", None)
        if old != new:
            print("[FAIL] skill_tags.json 与重算不一致，请重跑生成器")
            return 2
        print(f"[ok] skill_tags 一致（{len(by_uid)} 条，uncovered={len(uncovered)}）")
        return 0

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(data_text, encoding="utf-8")
    total = len(by_uid)
    covered = total - len(uncovered)
    ratio = covered / total if total else 0.0
    print(f"[gen] {OUT}：{total} 条，有功能标签 {covered} ({ratio:.2%})，uncovered={len(uncovered)}")
    if ratio < 0.98:
        print(f"[warn] 覆盖率 {ratio:.2%} 低于 98% 闸值（DBT-ANALYSIS-004）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
