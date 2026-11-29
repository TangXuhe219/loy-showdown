#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ADR-010 S1 · 技能描述批量中文→英文翻译（模式驱动）。

技能 description_en 的中文残留可归为几类模板句式：
- "敌方精灵" → "the target"
- "敌方" → "opponent"
- "自己" → "the user"
- "获得N层[X]" → "gains N stack(s) of [X]"
- "使敌方获得N层[X]" → "Causes the opponent to gain N stack(s) of [X]"
- "[应对X]" → "[counters X]"
- "永久+X" → "permanently +X"
- "威力翻倍" → "power is doubled"
- "能耗全免" → "costs no energy"
- 等等

替换规则按优先级从长到短匹配（最长匹配优先），避免短串误截断长串。
"""
import io
import re
import sys
import yaml
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

# ── 替换规则（长串优先：精确模式 → 通配模式） ──
# 格式：(正则, 替换模板)
RULES = [
    # ── 印记系统（高优先级） ──
    (r'使敌方获得(\d+)层\[(.+?)\]，使该\[\2\]层数翻倍', r'Causes the opponent to gain \1 stack(s) of [\2] and doubles their [\2] stacks'),
    (r'使该\[(.+?)\]层数翻倍', r'doubles their [\1] stacks'),
    (r'获得层数等于敌方\[(.+?)\]层数', r'gains stacks equal to the opponent\'s [\1] stacks'),
    (r'使敌方获得(\d+)层\[(.+?)\]', r'Causes the opponent to gain \1 stack(s) of [\2]'),
    (r'使敌方获得\[(.+?)\]', r'Causes the opponent to gain [\1]'),
    (r'己方队伍\[(.+?)\]层数', r'the team\'s [\1] stacks'),
    (r'己方队伍获得(\d+)层\[(.+?)\]', r'The team gains \1 stack(s) of [\2]'),
    (r'自己获得(\d+)层\[(.+?)\]', r'Gains \1 stack(s) of [\2]'),
    (r'自己获得\[(.+?)\]', r'Gains [\1]'),
    (r'自己获得1层\[(.+?)\]', r'Gains 1 stack of [\1]'),
    (r'获得(\d+)层\[(.+?)\]', r'Gains \1 stack(s) of [\2]'),
    (r'获得\[(.+?)\]', r'Gains [\1]'),
    (r'获得本技能combo hits永久\+(\d+)', r'The number of combo hits permanently increases by \1'),
    (r'本技能combo hits永久\+(\d+)', r'This skill\'s combo hits are permanently increased by \1'),
    (r'combo hits永久\+(\d+)', r'combo hits are permanently increased by \1'),
    (r'combo hits永久递增\+(\d+)', r'combo hits permanently increase by \1'),
    (r'永久\+(\d+)', r'permanently +\1'),

    # ── 伤害/效果通用 ──
    (r'对敌方精灵Deals physical damage', r'Deals physical damage to the target'),
    (r'对敌方精灵Deals magic damage', r'Deals magic damage to the target'),
    (r'对敌方精灵Deals (\w+) damage', r'Deals \1 damage to the target'),
    (r'对敌方精灵，', r'To the target: '),
    (r'对敌方精灵。', r'To the target. '),
    (r'对敌方精灵', r'to the target'),
    (r'自己的', r'the user\'s '),
    (r'自己的另一只精灵', r'another friendly creature'),
    (r'己方', r'allies'),
    (r'敌方', r'the opponent'),
    (r'自己', r'the user'),

    # ── 标记系统 ──
    (r'\[应对attack mark\]', r'[counters attack mark]'),
    (r'\[应对(.+?) mark\]', r'[counters \1 mark]'),
    (r'\[应对(.+?)\]', r'[counters \1]'),
    (r'该标记技能', r'the corresponding mark skill'),
    (r'该技能', r'this skill'),
    (r'该精灵', r'the creature'),

    # ── 数值效果 ──
    (r'威力永久\+(\d+)', r'power is permanently increased by \1'),
    (r'威力永久翻倍', r'power is permanently doubled'),
    (r'威力翻倍', r'power is doubled'),
    (r'威力增加(\d+)%', r'power is increased by \1%'),
    (r'伤害永久\+(\d+)%', r'damage permanently +\1%'),
    (r'伤害减少(\d+)%', r'damage reduced by \1%'),
    (r'能耗全免', r'costs no energy'),
    (r'本技能能耗全免', r'this skill costs no energy'),

    # ── 效果触发 ──
    (r'令己方排队下一次使用该技能', r'queues this skill for next use'),
    (r'从排队中取消该技能', r'removes this skill from the queue'),
    (r'打断被施放的技能', r'interrupts the skill being used'),
    (r'无法使用技能', r'cannot use skills'),
    (r'无法行动', r'cannot act'),
    (r'反转敌方所有增益和减益状态', r'Reverses all buffs and debuffs on the opponent'),
    (r'所有增益和减益状态', r'all buffs and debuffs'),
    (r'当回合结束时受到额外伤害', r'suffers additional damage at the end of the turn'),

    # ── 属性/部位 ──
    (r'火系', r'Fire'),
    (r'水系', r'Water'),
    (r'草系', r'Grass'),
    (r'电系', r'Electric'),
    (r'冰系', r'Ice'),
    (r'幽灵系', r'Ghost'),
    (r'龙系', r'Dragon'),
    (r'格斗系', r'Fighting'),
    (r'毒系', r'Poison'),
    (r'地面系', r'Ground'),
    (r'飞行系', r'Flying'),
    (r'超能系', r'Psychic'),
    (r'虫系', r'Bug'),
    (r'岩石系', r'Rock'),
    (r'恶系', r'Dark'),
    (r'钢系', r'Steel'),
    (r'妖精系', r'Fairy'),
    (r'普通系', r'Normal'),

    # ── 其他常见碎片 ──
    (r'以下效果', r'the following effects'),
    (r'存在时', r'when active'),
    (r'额外伤害', r'additional damage'),
    (r'受到伤害', r'damage taken'),
    (r'造成伤害', r'deals damage'),
    (r'每次命中', r'per hit'),
    (r'每回合', r'each turn'),
    (r'回复', r'recovers'),
    (r'恢复', r'restores'),
    (r'免疫', r'immune'),
    (r'必中', r'bypasses accuracy'),
    (r'无视', r'ignores'),
]

# ── 基于中文描述的模板化翻译映射 ──
# 对于"自己获得N层[X]"这类极常见的全中文片段，直接查替换表
FULL_CJK_PATTERNS = {
    # 通用印记模板
    "自己获得1层[mark]。": "Gains 1 stack of [mark].",
    "敌方获得1层[mark]。": "The opponent gains 1 stack of [mark].",
    "自己获得1层[burn mark]。": "Gains 1 stack of [burn mark].",
    "敌方获得1层[burn mark]。": "The opponent gains 1 stack of [burn mark].",
    "自己获得1层[attack mark]。": "Gains 1 stack of [attack mark].",
    "敌方获得1层[attack mark]。": "The opponent gains 1 stack of [attack mark].",
    "自己获得1层[speed mark]。": "Gains 1 stack of [speed mark].",
    "敌方获得1层[speed mark]。": "The opponent gains 1 stack of [speed mark].",
    "自己获得1层[sp mark]。": "Gains 1 stack of [sp mark].",
    "敌方获得1层[sp mark]。": "The opponent gains 1 stack of [sp mark].",
    "自己获得1层[defense mark]。": "Gains 1 stack of [defense mark].",
    "敌方获得1层[defense mark]。": "The opponent gains 1 stack of [defense mark].",
    "自己获得1层[gale mark]。": "Gains 1 stack of [gale mark].",
    "敌方获得1层[gale mark]。": "The opponent gains 1 stack of [gale mark].",
    "自己获得1层[momentum mark]。": "Gains 1 stack of [momentum mark].",
    "敌方获得1层[momentum mark]。": "The opponent gains 1 stack of [momentum mark].",
    "自己获得1层[dragon fang mark]。": "Gains 1 stack of [dragon fang mark].",
    "敌方获得1层[dragon fang mark]。": "The opponent gains 1 stack of [dragon fang mark].",
    "自己获得1层[spirit drain mark]。": "Gains 1 stack of [spirit drain mark].",
    "敌方获得1层[spirit drain mark]。": "The opponent gains 1 stack of [spirit drain mark].",
    "自己获得1层[photosynthesis mark]。": "Gains 1 stack of [photosynthesis mark].",
    "敌方获得1层[photosynthesis mark]。": "The opponent gains 1 stack of [photosynthesis mark].",
    "自己获得1层[moisture mark]。": "Gains 1 stack of [moisture mark].",
    "敌方获得1层[moisture mark]。": "The opponent gains 1 stack of [moisture mark].",
    "敌方获得2层[slowdown mark]。": "The opponent gains 2 stacks of [slowdown mark].",
    "自己获得1层[charge mark]。": "Gains 1 stack of [charge mark].",
    "敌方获得1层[charge mark]。": "The opponent gains 1 stack of [charge mark].",
    "敌方获得1层[meteor mark]。": "The opponent gains 1 stack of [meteor mark].",
    "敌方获得2层[meteor mark]。": "The opponent gains 2 stacks of [meteor mark].",
    "敌方获得4层[meteor mark]。": "The opponent gains 4 stacks of [meteor mark].",
    "敌方获得3层[meteor mark]。": "The opponent gains 3 stacks of [meteor mark].",
    "自己获得both attack mark和defense mark。": "Gains both [attack mark] and [defense mark].",
    "自己获得1个随机增益。": "Gains a random buff.",
    "对方精灵获得1层[mark]。": "The opponent gains 1 stack of [mark].",
    "敌方获得1层[sat mark]。": "The opponent gains 1 stack of [sat mark].",
    "自己获得1层[sat mark]。": "Gains 1 stack of [sat mark].",
    "自己获得1层[magic mark]。": "Gains 1 stack of [magic mark].",
    "敌方获得1层[magic mark]。": "The opponent gains 1 stack of [magic mark].",
    "己方队伍所有精灵获得1层[mark]。": "All team members gain 1 stack of [mark].",
    "敌方所有精灵获得1层[mark]。": "All opposing creatures gain 1 stack of [mark].",
    "己方全部精灵获得1层[mark]。": "All friendly creatures gain 1 stack of [mark].",
    "自己1层[fire mark]。": "Gains 1 stack of [fire mark].",
    "敌方2层[fire mark]。": "The opponent gains 2 stacks of [fire mark].",
}


def apply_rules(text: str) -> str:
    """按规则优先级替换中文片段；返回 (是否变更, 变更后文本)。"""
    changed = False
    for pattern, repl in RULES:
        if re.search(pattern, text):
            new_text = re.sub(pattern, repl, text)
            if new_text != text:
                changed = True
                text = new_text
    return changed, text


def main():
    yaml_path = Path("tools/i18n/en_terms.yaml")
    data = yaml.safe_load(yaml_path.read_text(encoding="utf-8"))

    cjk_re = re.compile(r"[\u4e00-\u9fff]")
    stats = {"full_resolved": 0, "partial_resolved": 0, "remaining": 0, "total_cjk": 0}
    detail: list[str] = []

    for e in data.get("skills", []) or []:
        desc = e.get("description_en")
        if not desc or not cjk_re.search(desc):
            continue
        stats["total_cjk"] += 1
        eid = str(e.get("id", ""))

        # 1) 全中文模板精确匹配
        if desc in FULL_CJK_PATTERNS:
            e["description_en"] = FULL_CJK_PATTERNS[desc]
            stats["full_resolved"] += 1
            continue

        # 2) 规则替换
        changed, new_desc = apply_rules(desc)
        if not cjk_re.search(new_desc):
            # 完全消除中文
            e["description_en"] = new_desc
            stats["partial_resolved"] += 1
            continue
        elif changed:
            # 部分替换，记录残留
            e["description_en"] = new_desc
            stats["partial_resolved"] += 1
            remaining = cjk_re.findall(new_desc)
            detail.append(f"  {eid}: {', '.join(remaining[:3])}")
        else:
            stats["remaining"] += 1
            remaining = cjk_re.findall(desc)
            detail.append(f"  {eid}: {', '.join(remaining[:3])}")

    # 写回 YAML（保持原始格式）
    output = yaml.dump(data, allow_unicode=True, default_flow_style=False, sort_keys=False)
    yaml_path.write_text(output, encoding="utf-8")

    print(f"=== 技能描述翻译统计 ===")
    print(f"  含中文残留总数：{stats['total_cjk']}")
    print(f"  全模板匹配修复：{stats['full_resolved']}")
    print(f"  规则部分/完全修复：{stats['partial_resolved']}")
    print(f"  仍需人工处理：{stats['remaining']}")
    if detail:
        print(f"\n=== 仍含中文的技能（共 {len(detail)} 条）===")
        for line in detail[:30]:
            print(line)
    # 残留扫描
    remaining_count = 0
    for e in data.get("skills", []) or []:
        desc = e.get("description_en") or ""
        if cjk_re.search(desc):
            remaining_count += 1
    print(f"\n=== 替换后扫描：{remaining_count} 条仍含中文 ===")


if __name__ == "__main__":
    main()
