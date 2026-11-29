#!/usr/bin/env python3
"""特性功能标签生成器（ADR-368 批 1）。

输入：
- `core/battle-ai/src/materials/trait_materials.json`（实现级特性材料：text + anchors）
- `assets/seed_data/pets.json`（形态内嵌 trait，用于统计真实特性名集合）

输出：
- `core/lineup-analysis/data/trait_tags.json`（生成物，禁止手改）

口径：
- 标签 = text/anchors 关键词规则；数值只抽取无歧义的常量（POWER_BONUS / COST_REDUCTION /
  HEAL_RATIO / ENERGY_* / DAMAGE_REDUCTION 等）。
- `conditional` = 是否依赖触发条件（使用某系技能 / 受到伤害 / 敌方层数 / 天气 / 入场…）。
  条件型数值**不进**伤害阈值，只进标签（L1-019 债 DBT-ANALYSIS-001）。
- 未收录材料的特性列入 `missing`，不猜效果。

用法：
    python tools/lineup/gen_trait_tags.py
    python tools/lineup/gen_trait_tags.py --check
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TRAITS = ROOT / "core" / "battle-ai" / "src" / "materials" / "trait_materials.json"
PETS = ROOT / "assets" / "seed_data" / "pets.json"
OUT = ROOT / "core" / "lineup-analysis" / "data" / "trait_tags.json"

NUM_RE = re.compile(
    r"(POWER_BONUS(?:_PER_STACK)?|COST_REDUCTION|HEAL_RATIO|ENERGY_LOSS|ENERGY_GAIN|"
    r"DAMAGE_REDUCTION|SPEED_BONUS|SPEED_MULTIPLIER|MAX_HP_RATIO|ATK_BONUS|DEF_BONUS)=([0-9.]+)"
)
CN_NUM_RULES = [
    ("power_pct", re.compile(r"威力\+(\d+)%")),
    ("speed_pct", re.compile(r"速度\+(\d+)%")),
    ("reduce_pct", re.compile(r"减伤(\d+)%")),
    ("heal_pct", re.compile(r"回复(\d+)%")),
]

STATUS_WORDS = {
    "中毒": "poison",
    "灼烧": "burn",
    "冻结": "freeze",
    "麻痹": "paralysis",
    "眩晕": "stun",
    "寄生": "parasite",
    "流血": "bleed",
}

TYPE_WORDS = {
    "普通": "normal",
    "草": "grass",
    "火": "fire",
    "水": "water",
    "光": "light",
    "地": "ground",
    "冰": "ice",
    "龙": "dragon",
    "电": "electric",
    "毒": "poison",
    "虫": "bug",
    "武": "fighting",
    "翼": "flying",
    "萌": "cute",
    "幽": "ghost",
    "恶": "dark",
    "机械": "machine",
    "幻": "phantom",
}

# 人工覆盖（自动解析会漏/误判的关键特性；按用户 2026-11-20 指出的两类）
TRAIT_OVERRIDES = {
    # 己方每有 1 只力竭精灵，自己双攻 +30% —— 典型后期成型，不适合首发
    "悲悯": {
        "conditions": [{"kind": "ally_fainted", "subject": "ally", "value": ""}],
        "readiness": "late_game",
        "role": "payoff",
    },
    # 敌方每 1 层中毒，自己连击数 +1 —— 需要队友先铺毒，不是开局成型
    "侵蚀": {
        "conditions": [{"kind": "enemy_status_stacks", "subject": "enemy", "value": "poison"}],
        "readiness": "needs_setup",
        "role": "payoff",
    },
    # 队伍存在被萌化精灵时双防 +50% —— 需要队友先进萌化状态，不是开局成型
    "护犊": {
        "conditions": [{"kind": "team_status", "subject": "team", "value": "moe"}],
        "readiness": "needs_setup",
        "role": "support",
    },
}

# 动态等级特性（ADR-338 等级三通道；ADR-368 P5）：等级随回合变化，
# 静态 60 级口径会系统性错判速度/伤害，报告须显式标记。
DYNAMIC_LEVEL_TRAITS = {
    "恶龙的奢望",
}


def semantics_for(name: str, text: str) -> tuple[list[dict], str, str]:
    """从实现级特性文本提取「条件 / 首发就绪度 / 角色」。

    readiness:
    - ready：开局即成立（无条件 / 入场 / 常驻）
    - needs_setup：需要先铺状态/天气/印记，开局不成立
    - late_game：依赖队友力竭/回合数等，典型后期成型
    - unknown：无材料
    """
    conditions: list[dict] = []

    if ("力竭" in text or "阵亡" in text) and ("己方" in text or "队友" in text or "我方" in text):
        conditions.append({"kind": "ally_fainted", "subject": "ally", "value": ""})

    for zh, en in STATUS_WORDS.items():
        if zh not in text:
            continue
        stacks = ("每有1层" in text or "每有 1 层" in text or "每层" in text or "层数" in text)
        if "敌方" in text and stacks:
            conditions.append({"kind": "enemy_status_stacks", "subject": "enemy", "value": en})
        if ("己方" in text or "队友" in text) and stacks:
            conditions.append({"kind": "ally_status_stacks", "subject": "ally", "value": en})

    if "敌方" in text and "印记" in text and ("每层" in text or "层数" in text or "每有1层" in text):
        conditions.append({"kind": "enemy_mark_stacks", "subject": "enemy", "value": ""})

    if "使用" in text and "技能后" in text:
        for zh, en in TYPE_WORDS.items():
            if f"{zh}系" in text:
                conditions.append({"kind": "ally_skill_type", "subject": "ally", "value": en})

    if "天气" in text and any(w in text for w in ("时", "下", "变为", "开启", "召唤")):
        conditions.append({"kind": "weather", "subject": "field", "value": ""})

    m = re.search(r"第(\d+)回合", text)
    if m:
        conditions.append({"kind": "turn_threshold", "subject": "battle", "value": m.group(1)})

    if "自身血量低于" in text or "自身生命低于" in text:
        conditions.append({"kind": "self_hp_below", "subject": "self", "value": ""})

    if ("队伍中每有1只" in text or "己方每有1只" in text):
        for zh, en in TYPE_WORDS.items():
            if f"{zh}系" in text:
                conditions.append({"kind": "team_type_count", "subject": "team", "value": en})

    if any(c["kind"] in ("ally_fainted", "turn_threshold") for c in conditions):
        readiness = "late_game"
    elif conditions:
        readiness = "needs_setup"
    else:
        readiness = "ready"

    role = "support"
    if conditions and any(w in text for w in ("每有", "每层", "层数", "力竭")):
        role = "payoff"
    if any(w in text for w in ("使敌方", "造成", "附加")) and any(zh in text for zh in STATUS_WORDS):
        role = "enabler"
    if "天气" in text and any(w in text for w in ("变为", "开启", "召唤")) and "每" not in text:
        role = "enabler"

    if name in TRAIT_OVERRIDES:
        override = TRAIT_OVERRIDES[name]
        return override["conditions"], override["readiness"], override["role"]
    return conditions, readiness, role


CONDITION_WORDS = (
    "使用",
    "受到",
    "敌方",
    "己方",
    "每层",
    "层数",
    "回合",
    "入场",
    "换人",
    "阵亡",
    "存活",
    "天气",
    "印记",
    "异常",
    "能量",
    "血量",
    "生命值",
    "触发",
)


def tags_for(text: str) -> tuple[list[str], dict[str, float], bool]:
    tags: set[str] = set()

    if "速度" in text:
        if any(w in text for w in ("提升", "增加", "%", "＋", "+", "提高")):
            tags.add("speed_up")
        if any(w in text for w in ("降低", "减少", "下降", "－", "-")):
            tags.add("speed_down")
    if any(w in text for w in ("威力", "伤害")) and any(
        w in text for w in ("提升", "增加", "%", "＋", "+", "提高")
    ):
        tags.add("damage_up")
    if any(w in text for w in ("减伤", "护盾", "抵挡")) or (
        ("防御" in text or "双防" in text)
        and any(w in text for w in ("提升", "增加", "提高", "+", "＋", "%"))
    ):
        tags.add("bulk_up")
    if any(w in text for w in ("回复", "回血", "治疗", "生命值")):
        tags.add("recovery")
    if any(w in text for w in ("天气", "晴天", "雨天", "沙暴", "雪天", "冰雹", "霜天")):
        tags.add("weather_set")
    if any(w in text for w in ("入场", "上场", "换人", "离场")):
        tags.add("on_switch")
    if any(w in text for w in ("灼烧", "中毒", "冻结", "麻痹", "睡眠", "混乱", "寄生", "眩晕", "流血")):
        tags.add("status_interaction")
    if any(w in text for w in ("免疫", "不受", "不会陷入")):
        tags.add("status_immune")
    if "能量" in text and any(w in text for w in ("获得", "回复", "恢复", "＋", "+")):
        tags.add("energy_gain")
    if "能耗" in text and any(w in text for w in ("降低", "减少", "减免", "－", "-")):
        tags.add("cost_reduce")
    if any(w in text for w in ("反击", "反伤", "反噬")):
        tags.add("counter_damage")
    if "复活" in text:
        tags.add("revive")
    if "印记" in text:
        tags.add("hazard_interaction")
    if "先制" in text:
        tags.add("priority")
    if "连击" in text:
        tags.add("multi_hit")
    if "克制" in text:
        tags.add("super_effective_synergy")
    if any(w in text for w in ("队友", "己方", "队伍")):
        tags.add("team_support")
    if any(w in text for w in ("自身受到", "自伤", "反作用", "自身损失")):
        tags.add("self_damage")
    if not tags:
        tags.add("trait_unknown")

    numbers: dict[str, float] = {}
    for m in NUM_RE.finditer(text):
        key = m.group(1).lower()
        try:
            numbers[key] = float(m.group(2))
        except ValueError:
            continue
    for key, pattern in CN_NUM_RULES:
        m = pattern.search(text)
        if m:
            try:
                numbers[key] = float(m.group(1))
            except ValueError:
                pass

    conditional = any(w in text for w in CONDITION_WORDS)
    return sorted(tags), numbers, conditional


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只比对数据面，不写文件")
    args = parser.parse_args()

    materials = json.loads(TRAITS.read_text(encoding="utf-8"))
    pets = json.loads(PETS.read_text(encoding="utf-8")).get("pets", [])

    names: Counter[str] = Counter()
    form_descriptions: dict[str, str] = {}
    for pet in pets:
        for form in pet.get("forms", []):
            trait = form.get("trait") or {}
            name = trait.get("name")
            if not name:
                continue
            names[name] += 1
            form_descriptions.setdefault(name, trait.get("description") or "")

    traits: dict[str, dict] = {}
    missing: list[str] = []
    for name in sorted(names):
        material = materials.get(name)
        if not material:
            missing.append(name)
            continue
        text = material.get("text") or ""
        tags, numbers, conditional = tags_for(text)
        conditions, readiness, role = semantics_for(name, text)
        traits[name] = {
            "tags": tags,
            "numbers": dict(sorted(numbers.items())),
            "conditional": conditional,
            "conditions": conditions,
            "readiness": readiness,
            "role": role,
            "anchors": material.get("anchors") or [],
        }

    # 动态等级特性：无实现级材料也要收录（报告须标记静态口径失真），补 dynamic_level 标签。
    for name in sorted(DYNAMIC_LEVEL_TRAITS & set(names)):
        entry = traits.get(name) or {
            "tags": [],
            "numbers": {},
            "conditional": True,
            "conditions": [{"kind": "turn_end", "subject": "self", "value": "level"}],
            "readiness": "ready",
            "role": "payoff",
            "anchors": [],
        }
        if "dynamic_level" not in entry["tags"]:
            entry["tags"] = sorted(set(entry["tags"]) | {"dynamic_level"})
        traits[name] = entry
        if name in missing:
            missing.remove(name)

    unique = len(names)
    covered = len(traits)
    ratio = covered / unique if unique else 0.0
    payload = {
        "schema": 1,
        "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "core/battle-ai/src/materials/trait_materials.json + assets/seed_data/pets.json",
        "rules_version": 1,
        "coverage": {
            "unique_names": unique,
            "with_material": covered,
            "ratio": round(ratio, 4),
        },
        "traits": traits,
        "missing": missing,
    }
    data_text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"

    if args.check:
        if not OUT.exists():
            print(f"[FAIL] 缺少产物：{OUT}")
            return 2
        old = json.loads(OUT.read_text(encoding="utf-8"))
        old.pop("generated_at", None)
        new = dict(payload)
        new.pop("generated_at", None)
        if old != new:
            print("[FAIL] trait_tags.json 与重算不一致，请重跑生成器")
            return 2
        print(f"[ok] trait_tags 一致（{covered}/{unique} = {ratio:.2%}）")
        return 0

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(data_text, encoding="utf-8")
    print(f"[gen] {OUT}：{covered}/{unique} 个特性有材料（{ratio:.2%}），missing={len(missing)}")
    if ratio < 0.90:
        print(f"[warn] 覆盖率 {ratio:.2%} 低于 90% 闸值（DBT-ANALYSIS-001）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
