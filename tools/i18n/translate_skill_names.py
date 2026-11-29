#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""批量翻译 en_terms.yaml 中 42 个 [TODO: untranslated name] 的技能名。"""
import io
import re
import sys

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

# ── 翻译映射：中文技能名 → 英文技能名 ──
TRANSLATIONS = {
    "滚雪球": "Snowball",
    "魔爪": "Dark Claw",
    "恶能量": "Dark Energy",
    "蝙蝠": "Bat",
    "撕裂": "Rend",
    "撕咬": "Fang",
    "暗突袭": "Shadow Strike",
    "极限撕裂": "Extreme Rend",
    "灾厄": "Calamity",
    "彼岸之手": "Hand from Beyond",
    "力量吞噬": "Power Drain",
    "欺诈契约": "Fraudulent Pact",
    "恶意逃离": "Malicious Retreat",
    "隐藏条款": "Hidden Clause",
    "等价交换": "Fair Trade",
    "恶念交换": "Sinister Swap",
    "迫害": "Persecute",
    "掠夺": "Plunder",
    "黑手": "Black Hand",
    "诋毁": "Slander",
    "栽赃": "Framing",
    "跌落": "Plunge",
    "骗局": "Scam",
    "牵连": "Collateral",
    "暗箱操作": "Rigging",
    "虚假破产": "False Bankruptcy",
    "趁火打劫": "Looting",
    "伪造账单": "Forged Invoice",
    "血契": "Blood Pact",
    "下注": "Gambit",
    "缓一缓": "Catch Breath",
    "飞箭": "Flying Arrow",
    "试飞": "Test Flight",
    "困兽": "Cornered Beast",
    "扬尘": "Dust Cloud",
    "急中生智": "Quick Wit",
    "友谊满溢": "Overflowing Friendship",
    "吹散": "Scatter",
    "杂耍": "Juggling",
    "限时特惠": "Limited Time Deal",
    "做好事": "Good Deed",
}

TODO_RE = re.compile(r'name_en: "(.+?) # \[TODO: untranslated name\]"')


def translate_line(line: str) -> str:
    """翻译单行 name_en。"""
    m = TODO_RE.search(line)
    if not m:
        return line
    cn_name = m.group(1)
    en_name = TRANSLATIONS.get(cn_name)
    if en_name:
        return line.replace(f'{cn_name} # [TODO: untranslated name]', en_name)
    return line


def main():
    filepath = "tools/i18n/en_terms.yaml"
    with open(filepath, "r", encoding="utf-8") as f:
        lines = f.readlines()

    changed = 0
    missing = []
    new_lines = []

    for line in lines:
        m = TODO_RE.search(line)
        if m:
            cn_name = m.group(1)
            en_name = TRANSLATIONS.get(cn_name)
            if en_name:
                new_lines.append(line.replace(
                    f'{cn_name} # [TODO: untranslated name]', en_name))
                changed += 1
                continue
            else:
                missing.append(cn_name)
        new_lines.append(line)

    with open(filepath, "w", encoding="utf-8") as f:
        f.writelines(new_lines)

    print(f"=== 技能名翻译完成 ===")
    print(f"  翻译: {changed}/{len(TRANSLATIONS)}")
    if missing:
        print(f"  未找到映射: {missing}")


if __name__ == "__main__":
    main()
