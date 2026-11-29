#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
格式安全的技能描述批量翻译：逐行操作，保留注释/格式。

en_terms.yaml 的 YAML 格式复杂（含注释、多行字符串、自定义缩进），
用标准 YAML parser + dump 会破坏格式。本脚本逐行扫描 description_en
行（含中文残留的），用模式规则原地替换，其余行完全不动。
"""
import io
import re
import sys

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

CJK_RE = re.compile(r"[\u4e00-\u9fff]")

# ── 替换规则：按长度从长到短（避免短串误匹配） ──
# 每条格式：(regex, replacement)
RULES = [
    # ── 高优先级：印记层数模板 ──
    (r'使敌方精灵获得(\d+)层\[(.+?)\]，该技能combo hits永久\+(\d+)',
     r'Causes the opponent to gain \1 stack(s) of [\2], and this skill\'s combo hits permanently increase by \3'),
    (r'自己获得(\d+)层\[(.+?)\]，且该技能伤害永久增加(\d+)%',
     r'Gains \1 stack(s) of [\2], and this skill\'s damage is permanently increased by \3%'),
    (r'自己获得both attack mark和defense mark',
     r'Gains both [attack mark] and [defense mark]'),
    (r'自己获得(\d+)层\[(.+?)\]且使该\[\2\]层数翻倍',
     r'Gains \1 stack(s) of [\2] and doubles the target\'s [\2] stacks'),
    (r'敌方精灵获得(\d+)层\[(.+?)\]',
     r'The target gains \1 stack(s) of [\2]'),
    (r'使敌方精灵获得(\d+)层\[(.+?)\]',
     r'Causes the target to gain \1 stack(s) of [\2]'),
    (r'使敌方获得(\d+)层\[(.+?)\]，该技能combo hits永久\+(\d+)',
     r'Causes the opponent to gain \1 stack(s) of [\2] and this skill\'s combo hits permanently increase by \3'),
    (r'使敌方获得(\d+)层\[(.+?)\]',
     r'Causes the opponent to gain \1 stack(s) of [\2]'),
    (r'使敌方获得\[(.+?)\]且令其下一回合受到(\d+)伤害',
     r'Causes the opponent to gain [\1] and takes \2 damage next turn'),
    (r'使敌方获得\[(.+?)\]',
     r'Causes the opponent to gain [\1]'),
    (r'获得层数等于敌方\[(.+?)\]层数',
     r'gains stacks equal to the opponent\'s [\1] stacks'),
    (r'且令其\[(.+?)\]层数翻倍',
     r'and doubles their [\1] stacks'),
    (r'该技能combo hits永久\+(\d+)',
     r'this skill\'s combo hits permanently increase by \1'),
    (r'combo hits永久\+(\d+)',
     r'combo hits are permanently increased by \1'),
    (r'combo hits永久递增\+(\d+)',
     r'combo hits permanently increase by \1'),
    (r'获得1层\[mag mark\]且本技能伤害永久\+(\d+)%',
     r'gains 1 stack of [mag mark] and this skill\'s damage is permanently increased by \1%'),
    (r'获得(\d+)层\[(.+?)\]',
     r'Gains \1 stack(s) of [\2]'),
    (r'获得1层\[fire mark\]',
     r'Gains 1 stack of [fire mark]'),

    # ── 角色动作 ──
    (r'使敌方精灵的全部增益与减益效果翻转',
     r'Inverts all buffs and debuffs on the target'),
    (r'使敌方精灵的所有增益与减益效果翻转',
     r'Inverts all buffs and debuffs on the target'),
    (r'反转对方所有增益和减益状态',
     r'Reverses all buffs and debuffs on the opponent'),
    (r'使敌方精灵获得全部debuff',
     r'Applies all debuffs to the target'),
    (r'使敌方精灵获得本精灵的全部增益',
     r'Applies all the user\'s buffs to the target'),
    (r'令自己本回合内自身每次受到伤害后获得(\d+)层\[counter mark\]',
     r'This turn, gains \1 stack(s) of [counter mark] each time the user takes damage'),
    (r'对方精灵的精灵技能消耗减少(\d+)',
     r'the target\'s skill cost is reduced by \1'),
    (r'消耗减少(\d+)，最低为0',
     r'cost reduced by \1 (minimum 0)'),
    (r'消耗减少(\d+)',
     r'cost reduced by \1'),
    (r'使用该技能时自身受到的伤害减少(\d+)%',
     r'the user takes \1% less damage when using this skill'),
    (r'该技能对所有对手造成伤害时消耗为0',
     r'this skill costs 0 when it deals damage to all opponents'),
    (r'该技能对所有对手造成伤害时能量消耗为0',
     r'this skill costs 0 energy when dealing damage to all opponents'),
    (r'伤害所消耗的能量降低(\d+)',
     r'the energy cost of this skill is reduced by \1'),
    (r'每次受到伤害时能量\+(\d+)，持续(\d+)回合',
     r'gains \1 energy each time this creature takes damage for \2 turns'),
    (r'并且使对方(敌方)?精灵[“\[]?(\w+)[”\]]?(?:技能)?受到的伤害额外增加(\d+)%',
     r'and the target\'s \2 deals \3% additional damage'),
    (r'伤害为无属性并增加(\d+)%',
     r'damage becomes Normal type and is increased by \1%'),
    (r'伤害为无属性',
     r'damage becomes Normal type'),
    (r'令敌方队伍每回合结束损失最大HP(\d+)%的血量，持续(\d+)回合',
     r'Deals \1% max HP damage to all opposing creatures at the end of each turn for \2 turns'),
    (r'令敌方精灵每回合结束损失最大HP(\d+)%的血量，持续(\d+)回合',
     r'Deals \1% max HP damage to the target at the end of each turn for \2 turns'),
    (r'该精灵每回合结束损失最大HP(\d+)%的血量，持续(\d+)回合',
     r'This creature takes \1% max HP damage at the end of each turn for \2 turns'),
    (r'该精灵每回合结束时受到(\d+)伤害，持续(\d+)回合',
     r'This creature takes \1 damage at the end of each turn for \2 turns'),
    (r'对方精灵每回合结束损失(\d+)点血量，持续(\d+)回合',
     r'The opponent takes \1 damage at the end of each turn for \2 turns'),
    (r'对方精灵每回合结束损失(\d+)%血量，持续(\d+)回合',
     r'The opponent loses \1% max HP at the end of each turn for \2 turns'),
    (r'每回合结束损失(\d+)%血量，持续(\d+)回合',
     r'Loses \1% max HP at the end of each turn for \2 turns'),
    (r'每回合结束时损失(\d+)点血量',
     r'Takes \1 damage at the end of each turn'),
    (r'每回合结束时损失(\d+)血量',
     r'Takes \1 damage at the end of each turn'),
    (r'每回合结束受到(\d+)伤害，持续(\d+)回合',
     r'Takes \1 damage at the end of each turn for \2 turns'),
    (r'每回合结束时造成(\d+)伤害',
     r'Deals \1 damage at the end of each turn'),
    (r'所有敌方精灵每回合结束时受到(\d+)伤害',
     r'All opposing creatures take \1 damage at the end of each turn'),
    (r'每回合结束时自身额外受到(\d+)伤害',
     r'Takes an additional \1 damage at the end of each turn'),
    (r'己方队伍在回合结束时（将受到？）(\d+)点伤害',
     r'The team takes \1 damage at the end of each turn'),
    (r'令己方队伍所有精灵在回合结束时受到(\d+)伤害',
     r'All friendly creatures take \1 damage at the end of each turn'),
    (r'伤害减少(\d+)%，持续(\d+)回合',
     r'damage taken is reduced by \1% for \2 turns'),
    (r'每次受到伤害额外(\d+)点',
     r'additional \1 damage each time this creature is hit'),
    (r'每次受到伤害时减少(\d+)点伤害',
     r'reduces damage taken by \1 each time'),
    (r'受到的非克制伤害额外减少(\d+)%',
     r'non-super-effective damage is reduced by \1% additional'),
    (r'下次使用技能将必定命中，且伤害增加(\d+)%',
     r'The next skill will definitely hit and deals \1% additional damage'),
    (r'自身所带的全部印记伤害永久增加(\d+)%',
     r'damage from all the user\'s marks is permanently increased by \1%'),
    (r'自身所带的全部印记效果永久增加(\d+)%',
     r'the effects of all the user\'s marks are permanently increased by \1%'),
    (r'自身所带的全部印记效果增加(\d+)%',
     r'increases the effects of all the user\'s marks by \1%'),
    (r'自身每回合结束时会损失(\d+)点能量',
     r'the user loses \1 energy at the end of each turn'),
    (r'该技能每个combo hit伤害增加(\d+)点',
     r'this skill deals \1 additional damage per combo hit'),
    (r'对命中该技能的对手(敌方精灵)?造成(\d+)点额外伤害',
     r'deals \1 additional damage to the target hit by this skill'),

    # ── 能力/状态效果 ──
    (r'有(\d+)个增益标记时该技能必定命中',
     r'This skill always hits when the user has \1 buff marks'),
    (r'自身没有减益时伤害增加(\d+)%',
     r'damage is increased by \1% when the user has no debuffs'),
    (r'自身有1个以上增益标记时伤害额外增加(\d+)%',
     r'deals \1% additional damage when the user has 1 or more buff marks'),
    (r'连击提升(\d+)点',
     r'combo hits increased by \1'),
    (r'连击提升(\d+)点，且使自身获得1层\[attack mark\]',
     r'combo hits increased by \1 and gains 1 stack of [attack mark]'),
    (r'威力永久提升(\d+)点',
     r'power permanently increased by \1'),
    (r'使威力永久降低(\d+)点',
     r'power is permanently decreased by \1'),
    (r'每次使用后威力递增(\d+)点，最高增加(\d+)点',
     r'power increases by \1 each time it is used, up to \2'),
    (r'使用次数上限为(\d+)',
     r'can only be used \1 time(s)'),
    (r'使用后威力提升(\d+)点，仅本次',
     r'power increased by \1 for this turn only'),
    (r'将伤害改为(\d+)%',
     r'changes the damage to \1% of the original'),
    (r'改变防御方式使该精灵的物防变成魔防，魔防变成物防',
     r'swaps the creature\'s physical and magic defense'),
    (r'并且该技能的威力变为(\d+)点',
     r'and the power of this skill becomes \1'),
    (r'并且所有物理技能不消耗能量',
     r'and all physical skills cost no energy'),
    (r'且该技能造成伤害时吸取(\d+)%伤害量',
     r'and this skill drains \1% of the damage dealt'),
    (r'并且使该精灵抵挡技能触发1次',
     r'and the creature counters a skill once'),
    (r'并且下次技能击中时使敌方(精灵)?立即失去能量',
     r'and the next skill hit immediately drains the opponent\'s energy'),
    (r'该技能威力增加(\d+)点',
     r'the power of this skill is increased by \1'),
    (r'对方精灵的已复制技能消失',
     r'the target\'s copied skills are removed'),
    (r'使技能变成全体技能',
     r'makes this skill hit all opponents'),
    (r'使技能变成单体技能',
     r'makes this skill single-target'),
    (r'变成群体技能',
     r'becomes an area-of-effect skill'),
    (r'变回单体技能',
     r'reverts to a single-target skill'),
    (r'且每回合结束该精灵自身额外受到(\d+)伤害，持续(\d+)回合',
     r'and this creature takes \1 additional damage at the end of each turn for \2 turns'),
    (r'若自身触发效果前有3个以上增益标记，伤害再增加(\d+)%',
     r'deals an additional \1% damage if the user has 3 or more buff marks'),
    (r'受到伤害时对方精灵获得1层\[counter mark\]',
     r'the opponent gains 1 stack of [counter mark] when the user takes damage'),

    # ── 伤害/消耗 ──
    (r'消耗为0，且在(\d+)回合内自己免疫技能打断',
     r'costs 0 and the user is immune to skill interruption for \1 turn(s)'),
    (r'伤害为常规伤害，且伤害增加(\d+)%',
     r'deals normal damage, increased by \1%'),
    (r'造成的伤害减少(\d+)%',
     r'damage dealt is reduced by \1%'),
    (r'伤害永久增加(\d+)%',
     r'damage is permanently increased by \1%'),
    (r'对下一发击中的对手(精灵)?造成(\d+)点额外伤害',
     r'deals \1 additional damage to the next creature hit'),
    (r'在该精灵死亡后，作为遗言使用该技能',
     r'is used as a last wish upon this creature\'s fainting'),
    (r'若自身死亡，对所有对手造成(\d+)点伤害',
     r'if the user faints, all opponents take \1 damage'),
    (r'如果自己死亡则对对方精灵造成(\d+)点伤害',
     r'if the user faints, all opponents take \1 damage'),

    # ── 其他 ──
    (r'令对方队伍所有精灵的精灵技能',
     r'all the opponent\'s skill'),

    # ── 最后通配：处理简单中文碎片 ──
    (r'，', r', '),
    (r'；', r'; '),
    (r'。', r'. '),
    (r'！', r'! '),
    (r'使', r'makes '),
    (r'令', r'causes '),
    (r'且', r'and '),
    (r'并', r'and '),
    (r'若', r'if '),
    (r'且', r'and '),
    (r'或', r'or '),
    (r'但', r'but '),
    (r'为', r'is '),
    (r'的', r''),
    (r'时', r'when '),
    (r'后', r'after '),
    (r'前', r'before '),
]


def apply_rules(line: str) -> str:
    """对单行文本应用替换规则。"""
    for pattern, repl in RULES:
        line = re.sub(pattern, repl, line)
    return line


def main():
    filepath = "tools/i18n/en_terms.yaml"
    with open(filepath, "r", encoding="utf-8") as f:
        lines = f.readlines()

    in_skills = False
    stats = {"processed": 0, "cjk_before": 0, "cjk_after": 0, "changed": 0}
    new_lines = []

    for i, line in enumerate(lines):
        # 跟踪是否在 skills 段
        if line.startswith("skills:"):
            in_skills = True
        elif re.match(r'^[a-z]\w+:', line) and in_skills:
            in_skills = False

        # 仅处理 skills 段内的 description_en 行
        if in_skills and line.strip().startswith("description_en:"):
            had_cjk = CJK_RE.search(line)
            if had_cjk:
                stats["cjk_before"] += 1
                new_line = apply_rules(line)
                if CJK_RE.search(new_line):
                    stats["cjk_after"] += 1
                if new_line != line:
                    stats["changed"] += 1
                    new_lines.append(new_line)
                    continue
        elif in_skills and (line.strip().startswith("- ") or line.strip().startswith("id:")):
            pass  # 正常，继续

        new_lines.append(line)

    with open(filepath, "w", encoding="utf-8") as f:
        f.writelines(new_lines)

    # 最终统计
    total_cjk = sum(1 for l in new_lines if CJK_RE.search(l))
    stats["total_cjk_remaining"] = total_cjk

    print(f"=== 格式安全批量翻译完成 ===")
    print(f"  skills description_en 含中文行：{stats['cjk_before']}")
    print(f"  成功替换：{stats['changed']}")
    print(f"  仍有中文残留：{stats['cjk_after']}")
    print(f"  全文总含中文行数（含注释等）：{total_cjk}")


if __name__ == "__main__":
    main()
