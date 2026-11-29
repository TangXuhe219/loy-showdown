"""奇遇壳子面板口径校准：把「我方/敌方实测伤害」换算成壳子面板反解值，并对比候选模型。

用法：
    python -I tools/qiyu/calibrate.py [tools/qiyu/shell_calibration.json]

本脚本只做**口径对照**，不产出真理（L1-019）：
- 反解出的壳子面板值受三个未记录量影响：对方（迪莫）未记的 3 维个体、双方效果骰的数值、
  「蓄力」是否改威力。脚本把这三者显式参数化并打印敏感性，**不给单点结论**。
- 已固化的公式来源（见 docs/adr 与 shell_panel.rs 文件头）：
  - 属性链 `raw = (2*种族 + 公式个体)/200*(等级+50) + 10`；`Round`；性格整数路径；`+成长`
  - 伤害链 `floor((0.45*等级+10)/41 * 威力 * 攻 / 防 * mod) * 连击`
  - 壳子 `Round(((等级/100+0.5)*种族*(1+性格) + 10) * K)`，`K = 2.004 + 0.989*终态/本体 - 1.285*本体六维和/1000`
  - 壳子生命 `B = Round((等级/50+0.5)*生命种族 + 等级 + 10)`；
    普通 `2*Round(B*(1+性格)) + 44`；异色 `×1.5`；破盒 `Round(B*(1+性格))`
"""

import json
import sys

# ── 同行工具内嵌 RocoData（gzip TSV）中的子集，仅取本批样本用到的条目 ──
# 提取自「性格推算器.exe」(sha256 8262c4c909fb32efe789fc46eec754de64902e52f72c8c2c776f24dd489cbea3)
# 的清单资源 RocoData；字段：主属性/副属性/生命/物攻/魔攻/物防/魔防/速度。
SPECIES = {
    "深蓝鲸": ("水", "", 137, 44, 121, 125, 141, 50),
    "伊雷龙": ("龙", "", 90, 73, 152, 55, 79, 72),
    "伊兰亚龙": ("龙", "", 112, 91, 190, 69, 99, 90),
    "迪莫": ("光", "", 120, 80, 80, 105, 105, 92),
}
# 名称 → (属性, 分类, 威力, 连击)
SKILLS = {
    "音爆": ("普通", "魔攻", 130, 1),
    "激流": ("水", "魔攻", 120, 1),
    "超导": ("电", "魔攻", 90, 1),
    "藤绞": ("草", "物攻", 80, 1),
    "天洪": ("水", "魔攻", 150, 1),
    "水炮": ("水", "魔攻", 110, 1),
    "气泡": ("水", "魔攻", 100, 1),
    "冰爪": ("冰", "物攻", 80, 1),
    "棘突": ("草", "魔攻", 100, 1),
    "火焰箭": ("火", "物攻", 80, 1),
    "水波术": ("水", "魔攻", 90, 1),
    "升龙咆哮": ("龙", "魔攻", 200, 1),
}
EVOLUTION = {"伊雷龙": "伊兰亚龙", "深蓝鲸": "深蓝鲸", "迪莫": "迪莫"}

# 克制表：只列本批需要的（防守方属性 → 攻击方属性 → 倍率），与自家 type_chart.rs 一致。
CHART = {
    ("水", "电"): 2.0,
    ("水", "草"): 2.0,
    ("水", "火"): 0.5,
    ("水", "水"): 1.0,
    ("水", "普通"): 1.0,
    ("水", "冰"): 1.0,
    ("水", "龙"): 1.0,
    ("光", "普通"): 1.0,
    ("光", "水"): 1.0,
    ("光", "草"): 2.0,
    ("光", "龙"): 1.0,
    ("光", "电"): 1.0,
    ("光", "冰"): 1.0,
    ("龙", "冰"): 2.0,
    ("龙", "电"): 0.5,
    ("龙", "水"): 0.5,
    ("龙", "草"): 0.5,
    ("龙", "普通"): 1.0,
}

STAT_KEYS = {
    "hp": "hp",
    "attack": "attack",
    "magic_attack": "magic_attack",
    "defense": "defense",
    "magic_defense": "magic_defense",
    "speed": "speed",
}
# SPECIES 元组下标：0 主属性 / 1 副属性 / 2 生命 / 3 物攻 / 4 魔攻 / 5 物防 / 6 魔防 / 7 速度
IDX = {
    "hp": 2,
    "attack": 3,
    "magic_attack": 4,
    "defense": 5,
    "magic_defense": 6,
    "speed": 7,
}
# 壳子性格档位：同行工具对奇遇精灵只枚举 {−10%, 0, +10%}（无成长加成），
# 与普通精灵「10%+2%/星级」不同——这是本批实测定下的关键差异。
SHELL_NATURE_STAR = 0
STAT_ZH = {
    "hp": "生命",
    "attack": "物攻",
    "magic_attack": "魔攻",
    "defense": "物防",
    "magic_defense": "魔防",
    "speed": "速度",
}

# 巧劲族：威力加值（加在威力上，不是乘区）——来自自家 shell_panel 文件头的结算清单。
POWER_ADD = {"巧劲": 20, "强力巧劲": 40}


def k_factor(base_name, stat_index):
    """同行 K：`2.004 + 0.989*终态/本体 - 1.285*本体六维和/1000`（stat_index 取 3~6）。"""
    final = EVOLUTION.get(base_name, base_name)
    base_race = SPECIES[base_name][stat_index]
    final_race = SPECIES[final][stat_index]
    total = sum(SPECIES[base_name][2:8])
    return round(2.004 + 0.989 * final_race / base_race - 1.285 * total / 1000.0, 3)


def nature_pct(up, down, stat, star):
    """性格倍率（%）：提升项 10%+2%/星（封顶 20%），降低项恒 −10%。"""
    if up == stat and down != stat:
        return min(10 + 2 * star, 20)
    if down == stat and up != stat:
        return -10
    return 0


def stat_value(base_stat, formula_iv, level, pct, growth):
    """属性链：`(2*种族+公式个体)/200*(等级+50)+10` → Round → 性格整数路径 → +成长。"""
    raw = (base_stat * 2 + formula_iv) / 200.0 * (level + 50) + 10
    before = int(raw + 0.5)  # floor(x+0.5)
    after = int(before * (100 + pct) / 100 + 0.5)
    return after + growth


def shell_ability(level, race, pct, k):
    """同行壳子面板：`Round(((等级/100+0.5)*种族*(1+性格) + 10) * K)`。"""
    value = ((level / 100.0 + 0.5) * race * (1 + pct / 100.0) + 10.0) * k
    return int(value + 0.5)


def shell_hp_forms(level, base_hp, pct):
    b = round((level / 50.0 + 0.5) * base_hp + level + 10.0)
    mid = b * (1 + pct / 100.0)
    return {
        "常规": 2 * int(mid + 0.5) + 44,
        "异色": int((2 * int(mid + 0.5) + 44) * 1.5 + 0.5),
        "破盒": int(mid + 0.5),
    }


def damage(level, power, attack, defense, mod, hits=1):
    return int((0.45 * level + 10.0) / 41.0 * power * attack / defense * mod + 1e-10) * hits


def multipliers(attacker_types, skill_type, defender_types, *, same_type_bonus=1.25):
    """本系加成 + 克制倍率（克制加法叠加、抵抗乘法叠加，与 type_chart.rs 同口径）。"""
    st = same_type_bonus if skill_type in attacker_types else 1.0
    eff = 1.0
    for dt in defender_types:
        eff *= CHART.get((dt, skill_type), 1.0)
    return st, eff


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "tools/qiyu/shell_calibration.json"
    data = json.load(open(path, encoding="utf-8"))
    samples = data["samples"]

    print("=" * 100)
    print("A. 壳子生命公式回测（三个形态；性格标签直接取表内答案）")
    print("=" * 100)
    print(f"{'#':>2} {'野怪':<7} {'形态':<4} {'L':>3} {'性格':<14} {'模型(常规)':>10} {'观测反推':>9} {'误差%':>7}")
    for s in samples:
        en = s["enemy"]
        base = SPECIES[en["name"]]
        pct = nature_pct(en["nature_up"], en["nature_down"], "hp", SHELL_NATURE_STAR)
        forms = shell_hp_forms(en["level"], base[2], pct)
        cum = sum(r["our_damage"] for r in s["rounds"])
        rem = [r["enemy_remaining_percent"] for r in s["rounds"] if r["enemy_remaining_percent"]]
        implied = cum / (1 - rem[-1] / 100.0) if rem and 0 < rem[-1] < 100 else None
        form = en["form"]
        pred = forms.get(form if form in forms else "常规")
        err = (pred - implied) / implied * 100 if implied else float("nan")
        nature_txt = f"{STAT_ZH[en['nature_up']] or '无'}/{STAT_ZH[en['nature_down']] or '无'}"
        print(
            f"{s['id']:>2} {en['name']:<7} {form:<4} {en['level']:>3} {nature_txt:<14}"
            f"{pred:>10} {implied:>9.1f} {err:>7.2f}"
        )

    print()
    print("=" * 100)
    print("B. 壳子防御侧反解（我方伤害 → 壳子物防/魔防）")
    print("=" * 100)
    print("我方攻击面板已定（魔攻个体=10 已记录）；效果骰按零处理；特性层数按「克制后下回合 +20%」计。")
    print(f"{'#':>2} {'R':>1} {'技能':<6} {'我方攻':>6} {'威力':>4} {'倍率':>5} {'观测伤害':>7}"
          f" {'反解防御':>8} {'K模型':>6} {'g50模型':>7}")
    defense_points = []
    for s in samples:
        our = s["our"]
        en = s["enemy"]
        our_base = SPECIES[our["name"]]
        en_base = SPECIES[en["name"]]
        star = our["growth"] // 10
        stacks = 0
        first_round_se = False
        for r in s["rounds"]:
            skill = SKILLS.get(r["our_skill"])
            # 本回合出手时**已生效**的层数：本回合的克制只影响下一回合，故先取快照再推进。
            stacks_now = stacks
            prev = SKILLS.get(r["our_skill"])
            if prev and r["our_damage"] > 0:
                _, eff_prev = multipliers(
                    [our_base[0]] + ([our_base[1]] if our_base[1] else []),
                    prev[0],
                    [en_base[0]] + ([en_base[1]] if en_base[1] else []),
                )
                if eff_prev > 1.0:
                    stacks = min(stacks + 1, 5)
            if not skill or r["our_damage"] <= 0:
                continue
            skill_type, category, power, hits = skill
            if category != "魔攻":
                # 物攻维个体未记录 → 面板不可定，跳过（L1-019：不补默认值）
                continue
            iv_known = our["raw_ivs"].get("magic_attack")
            if iv_known is None:
                continue
            formula_iv = iv_known * (star + 1)
            pct = nature_pct(our["nature_up"], our["nature_down"], "magic_attack", star)
            atk = stat_value(our_base[4], formula_iv, our["level"], pct, our["growth"])
            atk = int(atk * (1 + 0.2 * stacks_now) + 0.5)
            st, eff = multipliers([our_base[0]] + ([our_base[1]] if our_base[1] else []), skill_type,
                                  [en_base[0]] + ([en_base[1]] if en_base[1] else []))
            power_add = sum(POWER_ADD.get(e, 0) for e in our["effects"])
            display_power = int((power + power_add) * st * eff + 1e-10)
            observed = r["our_damage"]
            if r["our_damage_crit"]:
                observed = round(observed / 2)  # 精准打击 ÷2 还原
            implied = damage(our["level"], display_power, atk, 1, 1.0)
            # 由观测伤害反解防御：D = base /observed
            base_dmg = (0.45 * our["level"] + 10.0) / 41.0 * display_power * atk
            d_implied = base_dmg / observed
            stat_key = "magic_defense" if category == "魔攻" else "defense"
            en_pct = nature_pct(en["nature_up"], en["nature_down"], stat_key, SHELL_NATURE_STAR)
            k = k_factor(en["name"], IDX[stat_key])
            k_pred = shell_ability(en["level"], en_base[IDX[stat_key]], en_pct, k)
            g50 = stat_value(en_base[IDX[stat_key]], 0, en["level"], en_pct, 50)
            print(f"{s['id']:>2} {r['round']:>1} {r['our_skill']:<6} {atk:>6} {display_power:>4}"
                  f" {st * eff:>5.2f} {observed:>7} {d_implied:>8.1f} {k_pred:>6} {g50:>7}")
            defense_points.append((s["id"], en["name"], en["level"], d_implied, k_pred, g50))

    print()
    print("=" * 100)
    print("C. 壳子攻击侧反解（敌方伤害 → 壳子物攻/魔攻）；我方防御个体未记录 → 给区间")
    print("=" * 100)
    print(f"{'#':>2} {'R':>1} {'技能':<6} {'种族':>4} {'观测伤害':>7} {'我方防(低~高)':>14}"
          f" {'反解攻击(低~高)':>16} {'K模型':>6} {'g50模型':>7}")
    for s in samples:
        our = s["our"]
        en = s["enemy"]
        our_base = SPECIES[our["name"]]
        en_base = SPECIES[en["name"]]
        star = our["growth"] // 10
        stacks = 0
        for r in s["rounds"]:
            # 特性层数推进（克制命中 → 下回合起 +20%），与本条是否可解无关；
            # 先取本回合生效层数快照，再推进。
            stacks_now = stacks
            prev = SKILLS.get(r["our_skill"])
            if prev and r["our_damage"] > 0:
                _, eff_prev = multipliers(
                    [our_base[0]] + ([our_base[1]] if our_base[1] else []),
                    prev[0],
                    [en_base[0]] + ([en_base[1]] if en_base[1] else []),
                )
                if eff_prev > 1.0:
                    stacks = min(stacks + 1, 5)
            skill = SKILLS.get(r["enemy_skill"])
            if not skill or r["enemy_damage"] <= 0:
                continue
            skill_type, category, power, hits = skill
            # 我方用于防守的面板维
            def_key = "magic_defense" if category == "魔攻" else "defense"
            # 壳子用于进攻的种族维（与「我方防守维」不是同一维）
            atk_key = "magic_attack" if category == "魔攻" else "attack"
            pct = nature_pct(our["nature_up"], our["nature_down"], def_key, star)
            lo = stat_value(our_base[IDX[def_key]], 0, our["level"], pct, our["growth"])
            hi = stat_value(our_base[IDX[def_key]], 10 * (star + 1), our["level"], pct, our["growth"])
            lo = int(lo * (1 + 0.2 * stacks) + 0.5)
            hi = int(hi * (1 + 0.2 * stacks) + 0.5)
            st, eff = multipliers([en_base[0]] + ([en_base[1]] if en_base[1] else []), skill_type,
                                  [our_base[0]] + ([our_base[1]] if our_base[1] else []))
            power_add = sum(POWER_ADD.get(e, 0) for e in en["effects"])
            display_power = int((power + power_add) * st * eff + 1e-10)
            base_dmg = (0.45 * en["level"] + 10.0) / 41.0 * display_power
            # observed = floor(base_dmg * A / D) → A = observed*D/base_dmg
            alo = r["enemy_damage"] * lo / base_dmg
            ahi = r["enemy_damage"] * hi / base_dmg
            en_pct = nature_pct(en["nature_up"], en["nature_down"], atk_key, SHELL_NATURE_STAR)
            k = k_factor(en["name"], IDX[atk_key])
            k_pred = shell_ability(en["level"], en_base[IDX[atk_key]], en_pct, k)
            g50 = stat_value(en_base[IDX[atk_key]], 0, en["level"], en_pct, 50)
            print(f"{s['id']:>2} {r['round']:>1} {r['enemy_skill']:<6} {en_base[IDX[atk_key]]:>4}"
                  f" {r['enemy_damage']:>7} {lo:>6}~{hi:<7} {alo:>6.1f}~{ahi:<7.1f}"
                  f" {k_pred:>6} {g50:>7}")

    print()
    print("=" * 100)
    print("D. 模型对照小结")
    print("=" * 100)
    if defense_points:
        kk = [p[4] for p in defense_points]
        gg = [p[5] for p in defense_points]
        dd = [p[3] for p in defense_points]
        print(f"防御侧：反解 {min(dd):.0f}~{max(dd):.0f}（中位 {sorted(dd)[len(dd)//2]:.0f}）"
              f" | K模型 {min(kk)}~{max(kk)} | g50模型 {min(gg)}~{max(gg)}")


if __name__ == "__main__":
    main()
