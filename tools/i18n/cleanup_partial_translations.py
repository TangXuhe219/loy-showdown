#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
修复 en_terms.yaml 中部分翻译的 description_en 残留中文。
当前文件有 450 行含中文的 description_en，是中英混合状态（非全中文），
需要针对性清理。逐行操作，保留 YAML 格式/注释。
"""
import io
import re
import sys

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

from game_terms_dict import GAME_TERMS, PUNCT_MAP, CN_NUMS

CJK_RE = re.compile(r"[\u4e00-\u9fff]")

# ── 修复规则：针对已知的中英混合残留 ──
# 按长度从长到短排列，避免短串误匹配
CLEANUP_RULES = [
    # ── 高优先级：markmark 修复（"markmark" → "mark"）──
    (r"attack markmark", "attack mark"),
    (r"defense markmark", "defense mark"),
    (r"thorns markmark", "thorns mark"),
    (r"gale markmark", "gale mark"),
    (r"momentum markmark", "momentum mark"),
    (r"dragon fang markmark", "dragon fang mark"),
    (r"spirit drain markmark", "spirit drain mark"),
    (r"photosynthesis markmark", "photosynthesis mark"),
    (r"moisture markmark", "moisture mark"),
    (r"slowdown markmark", "slowdown mark"),
    (r"charge markmark", "charge mark"),
    (r"meteor markmark", "meteor mark"),
    (r"mag markmark", "mag mark"),
    (r"fire markmark", "fire mark"),
    (r"counter markmark", "counter mark"),
    # 通用 fallback
    (r"(\w+) markmark", r"\1 mark"),

    # ── "自己获得X层[Y]" → "Gains X stack(s) of [Y]" ──
    (r"自己获得(\d+)层\[([^\]]+)\]", r"Gains \1 stack(s) of [\2]"),

    # ── "敌方获得X层[Y]" → "The target gains X stack(s) of [Y]" ──
    (r"敌方获得(\d+)层\[([^\]]+)\]", r"The target gains \1 stack(s) of [\2]"),

    # ── "对敌方精灵" 前缀 → 移除（后续接 Deals/Deals）──
    (r"对敌方精灵(Deals)", r"\1"),

    # ── 其他混合残留碎片 ──
    (r"自己获得combo hits\+(\d+)", r"Gains combo hits+\1"),
    (r"自己获得both attacks\+(\d+)%和both defenses-(\d+)%",
     r"Gains both attacks+\1% and both defenses-\2%"),
    (r"敌方下回合获得眩晕", r"the target is stunned next turn"),
    (r"造 成打断", r"interrupts"),
    (r"打断被应对技能", r"interrupts the countered skill"),
    (r"造成(\d+)倍伤害", r"deals \1x damage"),
    (r"造成20倍伤害", r"deals 20x damage"),
    (r"应对attack mark", r"[counters attack mark]"),
    (r"应对defense mark", r"[counters defense mark]"),
    (r"应对\w+ mark", r"[counters mark]"),

    # ── 较长的混合片段 ──
    (r"赋予\[([^\]]+)\]层数permanently \+1", r"increases [\1] stacks by 1 permanently"),
    (r"获得层数等于the opponent\[([^\]]+)\]层数", r"gains stacks equal to the opponent's [\1] stacks"),
    (r"层数翻倍", "stacks doubled"),
    (r"消耗所有能量", "spends all energy"),
    (r"消耗越高, 伤害越高", "the higher the cost, the higher the damage"),
    (r"每应对成功1次", "each successful counter"),
    (r"普通系技能", "normal-type skills"),
    (r"获得全attack mark技能", "gains all attack mark skills"),
    (r"除本回合makes用技能", "except using skills this turn"),
    (r"其他技能energy cost", "other skills energy cost"),
    (r"和速度-(\d+)", r" and speed-\1"),
    (r"和魔防-(\d+)%", r" and magic defense-\1%"),
    (r"和魔攻\+(\d+)%", r" and magic attack+\1%"),
    (r"速度\+(\d+)", r"speed+\1"),
    (r"技能power \+(\d+)", r"skill power +\1"),
    (r"受 到致命伤害", "takes lethal damage"),
    (r"减免伤害becomes回复the user生命", "damage reduction becomes healing for the user"),
    (r"每回合随机变成己方队伍中其他creature技能",
     "each turn randomly becomes another friendly creature's skill"),
    (r"每回合随机变成the opponent任意creature技能",
     "each turn randomly becomes any opposing creature's skill"),
    (r"the opponent本回合makes用技能energy cost \+(\d+)",
     r"the opponent's skill energy cost +\1 this turn"),
    (r"the opponent获得全attack mark技能energy cost \+(\d+)",
     r"the opponent gains all attack mark skills, energy cost +\1"),
    (r"the opponent除本回合", "the opponent except this turn"),
    (r"the opponent获得\[([^\]]+)\]", r"the opponent gains [\1]"),
    (r"用 after if", " after use if"),
    (r"用 when ", " when "),
    (r"makes用", "use"),
    (r"makes用技能", "use skills"),
    (r"makesthe opponent", "makes the opponent"),
    (r"技能combo hits翻倍", "skill combo hits doubled"),
    (r"技能powerpermanently", "skill power permanently"),
    (r"Energy cost permanently \+2", "energy cost permanently +2"),
    (r"Energy cost permanently -1", "energy cost permanently -1"),

    # ── 第三轮补充 ──
    (r"该技能combo hits翻倍", "this skill's combo hits doubled"),
    (r"下一次attack mark when", "next attack mark when"),
    (r"本回合受 到致命伤害", "takes lethal damage this turn"),
    (r"保留1生命值", "retains 1 HP"),
    (r"该技能energy cost -2", "this skill's energy cost -2"),
    (r"每回合随机变成the user未携带技能",
     "each turn randomly becomes a skill not carried by the user"),
    (r"体重越低, 威力越高", "the lower the weight, the higher the power"),
    (r"体重越高, this skill威力越高",
     "the higher the weight, the higher the power of this skill"),
    (r"获得combo hits-4", "gains combo hits-4"),
    (r"每失去5%生命, this skill威力-10",
     "for every 5% HP lost, this skill's power -10"),
    (r"消耗全部生命", "spends all HP"),
    (r"驱散the opponent(\d+)层\[([^\]]+)\]",
     r"dispels \1 layers of [\2] from the opponent"),
    (r"下一次行 动获得Swift \+(\d+)", r"next action gains Swift +\1"),
    (r"获得both attacks\+(\d+)%", r"gains both attacks+\1%"),
    (r"期间the user每受到1次attack mark伤害",
     "while the user takes attack mark damage each time"),
    (r"本次attack mark未被防御技能应对",
     "this attack mark is not countered by a defensive skill"),
    (r"则Dispel", "then dispel"),
    (r"魔攻技能", "magic attack skill"),
    (r"每次use其他草系技能 after",
     "after each use of another grass-type skill"),
    (r"和4能量", " and 4 energy"),
    (r"和(\d+)能量", r" and \1 energy"),
    (r"获得魔攻\+(\d+)%", r"gains magic attack+\1%"),
    (r"获得物理攻击\+(\d+)%", r"gains physical attack+\1%"),
    (r"获得物理防御\+(\d+)%", r"gains physical defense+\1%"),
    (r"获得魔防\+(\d+)%", r"gains magic defense+\1%"),
    (r"随 after Switch out", "on switch out"),
    (r"该技能威力", "this skill's power"),
    (r"该技能energy cost", "this skill's energy cost"),
    (r"技能energy cost", "skill energy cost"),
    (r"and该技能", " and this skill"),
    (r"and该", " and the"),
    (r"the opponent获得", "the opponent gains"),
    (r"the opponent造成", "the opponent deals"),
    (r"the user未携带技能", "a skill not carried by the user"),
    (r"驱散", "dispels"),
    (r"应对成功", "successfully countered"),

    # ── 第四轮补充 ──
    (r"this skillcombo hits翻倍", "this skill's combo hits doubled"),
    (r"技能威力翻倍", "skill power doubled"),
    (r"this skill威力和赋予burn翻倍",
     "this skill's power and burn application doubled"),
    (r"this skill 威力-(\d+)", r"this skill's power -\1"),
    (r"威力becomes(\d+)倍", r"power becomes \1x"),
    (r"威力翻倍", "power doubled"),
    (r"吸血(\d+)%", r"lifesteal \1%"),
    (r"场下每个creatureRecover", "each benched creature recovers"),
    (r"场下每个creature", "each benched creature"),
    (r"下次attack mark技 能威力翻倍", "next attack mark skill power doubled"),
    (r"attack mark技 能", "attack mark skill"),
    (r"其他火系技能", "other fire-type skills"),
    (r"其他草系技能", "other grass-type skills"),
    (r"其他水系技能", "other water-type skills"),
    (r"其他冰系技能", "other ice-type skills"),
    (r"其他电系技能", "other electric-type skills"),
    (r"其他恶系技能", "other dark-type skills"),
    (r"其他龙系技能", "other dragon-type skills"),
    (r"其他钢系技能", "other steel-type skills"),
    (r"其他普通系技能", "other normal-type skills"),
    (r"其他飞行系技能", "other flying-type skills"),
    (r"其他妖精系技能", "other fairy-type skills"),
    (r"其他虫系技能", "other bug-type skills"),
    (r"其他格斗系技能", "other fighting-type skills"),
    (r"其他毒系技能", "other poison-type skills"),
    (r"其他地面系技能", "other ground-type skills"),
    (r"其他岩石系技能", "other rock-type skills"),
    (r"其他幽灵系技能", "other ghost-type skills"),
    (r"身上burn翻倍", "burn on them doubled"),
    (r"触发(\d+)次burn伤害", r"triggers burn damage \1 time(s)"),
    (r"触发1次burn伤害", "triggers burn damage once"),
    (r"获得(\d+)层", r"gains \1 stacks"),
    (r"该技能的威力", "this skill's power"),
    (r"本回合受 到致命伤害", "takes lethal damage this turn"),
    (r"下一次行 动获得Swift \+(\d+)", r"next action gains Swift +\1"),
    (r"下一次行 动", "next action"),
    (r"打断", "interrupt"),

    # ── 剩余单个中文字符碎片（谨慎匹配） ──
    (r"永 久\+", "permanently +"),
    (r"永久\+", "permanently +"),
    (r"，", ", "),
    (r"。", ". "),
    (r"；", "; "),
    (r"回合结束", "end of turn"),
    (r"能量耗尽", "energy is depleted"),
    (r"本技能", "this skill"),
    (r"本次技能", "this skill"),
    (r"和敌方", " and the opponent"),
    (r"和对方", " and the opponent"),
    (r"敌方", "the opponent"),
    (r"自己", "the user"),
    (r"自身", "the user"),
    (r"精灵", "creature"),
    (r"对方", "the opponent"),
    (r"造成", "deals"),
    (r"使", "makes"),
    (r"令", "causes"),
    (r"且", " and "),
    (r"并", " and "),
    (r"若", " if "),
    (r"或", " or "),
    (r"但", " but "),
    (r"为", " is "),
    (r"的", ""),
    (r"时", " when "),
    (r"后", " after "),
    (r"前", " before "),
]

def clean_line(line: str) -> str:
    """对单行文本应用清理规则（三轮：零宽清理 + 特定规则 + 通用词典）。"""
    # 第零轮：清理零宽字符（U+200B 等）
    line = line.replace("\u200b", "").replace("\u200c", "").replace("\u200d", "").replace("\ufeff", "")

    # 第一轮：特定模式规则
    for pattern, repl in CLEANUP_RULES:
        line = re.sub(pattern, repl, line)

    # 第二轮：通用词典替换（仅处理残余中文字符）
    if CJK_RE.search(line):
        # 中文标点
        for cn, en in PUNCT_MAP.items():
            line = line.replace(cn, en)
        # 中文数字
        for cn, ar in CN_NUMS.items():
            line = line.replace(cn, ar)
        # 游戏术语（按长度从长到短，避免短串误匹配）
        for cn in sorted(GAME_TERMS.keys(), key=len, reverse=True):
            if CJK_RE.search(line):
                line = line.replace(cn, GAME_TERMS[cn])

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
        elif re.match(r"^[a-z]\w+:", line) and in_skills:
            in_skills = False

        # 仅处理 skills 段内的 description_en 行
        if in_skills and line.strip().startswith("description_en:"):
            had_cjk = CJK_RE.search(line)
            if had_cjk:
                stats["cjk_before"] += 1
                new_line = clean_line(line)
                if CJK_RE.search(new_line):
                    stats["cjk_after"] += 1
                if new_line != line:
                    stats["changed"] += 1
                    new_lines.append(new_line)
                    continue

        new_lines.append(line)

    with open(filepath, "w", encoding="utf-8") as f:
        f.writelines(new_lines)

    print("=== 清理残留中文完成 ===")
    print(f"  skills description_en 含中文行：{stats['cjk_before']}")
    print(f"  成功替换：{stats['changed']}")
    print(f"  仍有中文残留：{stats['cjk_after']}")


if __name__ == "__main__":
    main()
