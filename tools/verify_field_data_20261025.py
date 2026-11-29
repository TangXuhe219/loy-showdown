#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""野外实测三局 vs 伤害公式 v2 双假设验证（2026-10-25 · ADR-190 债①②③收敛）。

数据来源：用户 2026-10-25 PVE 实测三局（伊贝儿，技能除厄/血气/抽枝），
种族值/技能数据取自 assets/seed_data/seed_rust.db（伊贝儿 d5071d51080f1c30，
除厄 7040610 火系魔攻60，血气 7020800 防御技「减伤60%」，抽枝 7030530 草系物攻90）。

双假设：
- H0（现行实现，ADR-190 落地口径）：stat = round(round(基础式)×(1+性格)) + 成长值；HP 吃性格。
- H1（面板增量实测推断）：stat = round((round(基础式) + 成长值) × (1+性格))；HP 不吃性格。
  （external-source 846 行金标准不含性格，两假设在其上等价——性格乘区位置只能靠实测分辨。）

验证面：
A. 小火马面板 12 值（G2 31级0星 / G3 31级1星，含星级成长与个体翻倍的受控对照）
B. 伊贝儿 HP（血条百分比粒度反解区间 vs 培养公式）
C. 五个伤害点（78/79/86/31/34 + 野怪反击 17）vs 伤害链（含等级系数 L30/31/38 = 债①）
D. 血气 = 最终乘区 ×0.4（技能描述「减伤60%」）
"""
from fractions import Fraction

R = Fraction  # 精确有理数


def ue4_round(x: Fraction) -> int:
    """UE4 float32 舍入模型：恰为 N+0.5 → N（向下），其余 half-up。"""
    fl = x.numerator // x.denominator  # floor
    frac = x - fl
    if frac == R(1, 2):
        return fl
    if frac > R(1, 2):
        return fl + 1
    return fl


def base_stat(race: int, fiv: int, level: int, is_hp: bool) -> Fraction:
    core = 2 * race + fiv
    if is_hp:
        return R(core * (level + 25), 100) + level + 10
    return R(core * (level + 50), 200) + 10


def stat_h0(race, fiv, level, stage, nature_mod, is_hp):
    """H0：round(基础式) → ×性格 round → +成长值（现行 ADR-190 实现）。"""
    g = 20 * stage if is_hp else 10 * stage
    before = ue4_round(base_stat(race, fiv, level, is_hp))
    after = ue4_round(R(before) * (1 + R(nature_mod)))
    return after + g


def stat_h1(race, fiv, level, stage, nature_mod, is_hp):
    """H1：round(基础式) → +成长值 → ×性格 round（HP 性格恒 0）。"""
    g = 20 * stage if is_hp else 10 * stage
    m = 0 if is_hp else nature_mod  # HP 不吃性格
    before = ue4_round(base_stat(race, fiv, level, is_hp))
    return ue4_round(R(before + g) * (1 + R(m)))


# ── 实测数据（用户三局）──
# 小火马：性格 加速度(×1.2)减生命(HP—见假设)，个体 物攻raw9 魔防raw7（全程不变）
# G1: 30级0星（面板未记录）
# G2: 31级0星 面板 生命104 物攻59 魔攻114 速度100 物防67 魔防85
# G3: 31级1星 面板 生命124 物攻73 魔攻124 速度112 物防77 魔防98
G2_PANEL = {"hp": 104, "attack": 59, "magic_attack": 114, "speed": 100, "defense": 67, "magic_defense": 85}
G3_PANEL = {"hp": 124, "attack": 73, "magic_attack": 124, "speed": 112, "defense": 77, "magic_defense": 98}
NATURE = {"hp": -0.1, "speed": 0.2}  # 减生命/加速度；其余中性（H1 中 HP 恒中性）
RAW_IV = {"attack": 9, "magic_defense": 7}

# 伊贝儿（种族值自 seed_rust.db）：hp94 atk73 mag72 def88 mdef88 spd72，草系
YBE = {"hp": 94, "attack": 73, "magic_attack": 72, "defense": 88, "magic_defense": 88, "speed": 72}
# 除厄：火系魔攻60（STAB：小火马火系 → 1.25；火克草 → ×2）
# 血气：减伤60%（final ×0.4）；抽枝：草系物攻90（草打火 → ×0.5；见双抗讨论）


def solve_races():
    """由 G2 面板反推小火马种族值（H1 语义；魔攻两种候选 128/129）。"""
    # HP: round(2Rh×0.56+41)=104（无性格）
    # 物攻: round((2Ra+9)×0.405+10)=59；魔攻: round(2Rm×0.405+10)=114
    # 速度: round(round(2Rs×0.405+10)×1.2)=100；物防: round(2Rd×0.405+10)=67
    # 魔防: round((2Rmd+7)×0.405+10)=85
    cands = {}
    # 遍历 40..200 找全部精确命中
    def find(pred, lo=40, hi=200):
        return [x for x in range(lo, hi) if pred(x)]
    cands["hp"] = find(lambda r: stat_h1(r, 0, 31, 0, 0, True) == G2_PANEL["hp"])
    cands["attack"] = find(lambda r: stat_h1(r, RAW_IV["attack"], 31, 0, 0, False) == G2_PANEL["attack"])
    cands["magic_attack"] = find(lambda r: stat_h1(r, 0, 31, 0, 0, False) == G2_PANEL["magic_attack"])
    cands["speed"] = find(lambda r: stat_h1(r, 0, 31, 0, NATURE["speed"], False) == G2_PANEL["speed"])
    cands["defense"] = find(lambda r: stat_h1(r, 0, 31, 0, 0, False) == G2_PANEL["defense"])
    cands["magic_defense"] = find(lambda r: stat_h1(r, RAW_IV["magic_defense"], 31, 0, 0, False) == G2_PANEL["magic_defense"])
    return cands


def verify_panel(races):
    ok = [0, 0]
    for name, panel, stage in (("G2(31级0星)", G2_PANEL, 0), ("G3(31级1星)", G3_PANEL, 1)):
        print(f"  {name}:")
        for i, stat in enumerate(["hp", "attack", "magic_attack", "speed", "defense", "magic_defense"]):
            fiv = RAW_IV.get(stat, 0) * (stage + 1)
            m = NATURE.get(stat, 0)
            h0 = stat_h0(races[stat], fiv, 31, stage, m, stat == "hp")
            h1 = stat_h1(races[stat], fiv, 31, stage, m, stat == "hp")
            obs = panel[stat]
            m0 = "✓" if h0 == obs else f"✗(H0={h0})"
            m1 = "✓" if h1 == obs else f"✗(H1={h1})"
            if h0 == obs: ok[0] += 1
            if h1 == obs: ok[1] += 1
            print(f"    {stat:14s} 实测{obs:4d}  H0 {m0:10s}  H1 {m1}")
    return ok


def damage(atk, power_mult, lc, deff, final=1):
    """伤害链：floor(atk × display_power × LC / def × final)。display_power 精确乘后 UE4 取整。"""
    display = ue4_round(R(power_mult))
    raw = R(atk) * display * lc / deff * R(final)
    return raw.numerator // raw.denominator  # floor


def lc_current(level):
    return R(R(45 * level, 100) + 10, 41)


def main():
    print("═" * 70)
    print("A. 小火马种族值反推（H1 语义，G2 面板六维精确命中）")
    cands = solve_races()
    print("  候选：", cands)
    races = {k: v[0] for k, v in cands.items()}
    assert all(len(v) >= 1 for v in cands.values()), "存在无解维！"
    print(f"  取用：{races}")
    print()
    print("B. 面板 12 值双假设对照（H0=现行实现 / H1=成长先于性格+HP无性格）")
    ok0, ok1 = verify_panel(races)
    print(f"  → H0 命中 {ok0}/12，H1 命中 {ok1}/12")
    print()

    print("C. 伊贝儿 HP 反解（血条 1% 粒度区间）")
    # G1(#1 37级): 78伤→剩70%(失30%)；+31→57%(失43%)
    # G2(#2 37级): 79→69%(31%)；+79→38%(62%)
    # G3(#3 38级): 86→67%(33%)；+34→53%(47%)
    # 手工区间（脚本内直接算）：
    for label, cums, pcts in [
        ("G1 #1(37级)", [78, 109], [30, 43]),
        ("G2 #2(37级)", [79, 158], [31, 62]),
        ("G3 #3(38级)", [86, 120], [33, 47]),
    ]:
        ws = []
        for c, p in zip(cums, pcts):
            lo = R(200 * c, 2 * p + 1)   # 100c/(p+0.5)
            hi = R(200 * c, 2 * p - 1)   # 100c/(p-0.5)
            ws.append((lo, hi))  # HP ∈ [lo, hi)
        inter_lo = max(w[0] for w in ws)
        inter_hi = min(w[1] for w in ws)
        ints = [x for x in range(150, 400) if inter_lo <= x < inter_hi]
        print(f"  {label}: HP 区间 [{float(inter_lo):.1f}, {float(inter_hi):.1f}) → 整数 {ints}")
    for lv in (37, 38):
        f = stat_h1(YBE["hp"], 0, lv, 0, 0, True)
        f5 = stat_h1(YBE["hp"], 0, lv, 5, 0, True)
        print(f"  伊贝儿 {lv}级 0星公式 HP = {f}；5星 = {f5}（实测 ~256 → 非培养公式值）")
    print()

    print("D. 伤害五点 + 等级系数（债①：现行 (0.45L+10)/41 形态检验）")
    # 攻方面板：G1 30级魔攻=反推；G2=114；G3=124（实测）；伊贝儿魔防按「战斗=无性格公式值」与「捕捉性格生效」两口径
    atk30 = stat_h1(races["magic_attack"], 0, 30, 0, 0, False)
    print(f"  小火马 30级魔攻(反推) = {atk30}")
    mdef_neutral_37 = stat_h1(YBE["magic_defense"], 0, 37, 0, 0, False)
    mdef_down_37 = stat_h1(YBE["magic_defense"], 0, 37, 0, -0.1, False)
    mdef_neutral_38 = stat_h1(YBE["magic_defense"], 0, 38, 0, 0, False)
    print(f"  伊贝儿魔防：37级中性={mdef_neutral_37} 37级魔防↓={mdef_down_37} 38级中性={mdef_neutral_38}")
    print(f"  （37级0星捕捉确认：#1性格减魔防 #2#3魔防中性；战斗口径待分辨）")
    print()
    # display_power = round(60 × 1.25(STAB) × 2(火克草)) = 150
    disp = ue4_round(R(60) * R(5, 4) * 2)
    print(f"  除厄 display_power = round(60×1.25×2) = {disp}")
    # 修正模型：野怪战斗防御 = 中性公式值 / 0.689？——不预设，直接列「实测 μ=LC×k/def」
    print("  逐点（def=中性公式值口径，k 列 = 观测/预测）：")
    rows = [
        ("G1 78", atk30, 30, mdef_neutral_37, 78, 1),
        ("G2 79", 114, 31, mdef_neutral_37, 79, 1),
        ("G3 86", 124, 31, mdef_neutral_38, 86, 1),
        ("G1' 31(血气)", atk30, 30, mdef_neutral_37, 31, R(2, 5)),
        ("G3' 34(血气)", 124, 31, mdef_neutral_38, 34, R(2, 5)),
    ]
    for label, atk, lv, df, obs, final in rows:
        pred = damage(atk, R(60) * R(5, 4) * 2, lc_current(lv), df, final)
        ratio = R(obs, pred) if pred else None
        print(f"    {label:12s} 预测 {pred:4d}  实测 {obs:3d}  实测/预测 = {float(ratio):.4f}")
    print()
    # 野怪反击：抽枝 草系物攻90，伊贝儿#3 38级攻击（无性格公式值），小火马 G3 物防 77（实测面板）
    atk_ybe = stat_h1(YBE["attack"], 0, 38, 0, 0, False)
    for label, type_mult, note in [
        ("草打火 ×0.5（单抗）", R(1, 2), "若小火马纯火"),
        ("草打火+X ×0.25（双抗）", R(1, 4), "若小火马火+抗草副属性"),
    ]:
        disp2 = ue4_round(R(90) * R(5, 4) * type_mult)
        d = damage(atk_ybe, R(90) * R(5, 4) * type_mult, lc_current(38), 77)
        print(f"    抽枝打小火马（atk={atk_ybe}）[{label}]：display={disp2} → {d}（实测 17）")
    print()
    print("E. 血气 = final ×0.4（技能描述「减伤60%」）")
    print("   G1: 78 → 78×0.4 = 31.2 → 31 ✓；G3: 86 → 86×0.4 = 34.4 → 34 ✓（见上表 final 行）")


def final_model_check():
    """终局模型 M1（2026-10-25 修订一）：非HP = round((round(基础)+成长)×性格)；HP = round(round(基础)×性格)+成长。
    种族值：HP67/物攻56/魔攻129/物防70/魔防89 = 库(seed_rust.db 火红尾)精确一致；
    速度 90 = 实测反推（库 100 与面板矛盾——库字段待图鉴核验）。"""
    races = {"hp": 67, "attack": 56, "magic_attack": 129, "speed": 90, "defense": 70, "magic_defense": 89}
    raw_iv = {"attack": 9, "magic_defense": 7}
    nature = {"hp": -0.1, "speed": 0.2}
    ok = 0
    for label, panel, stage in (("G2(31级0星)", G2_PANEL, 0), ("G3(31级1星)", G3_PANEL, 1)):
        for stat in ["hp", "attack", "magic_attack", "speed", "defense", "magic_defense"]:
            fiv = raw_iv.get(stat, 0) * (stage + 1)
            m = nature.get(stat, 0)
            is_hp = stat == "hp"
            base = ue4_round(base_stat(races[stat], fiv, 31, is_hp))
            g = 20 * stage if is_hp else 10 * stage
            v = (ue4_round(R(base) * (1 + R(m))) + g) if is_hp else ue4_round(R(base + g) * (1 + R(m)))
            hit = "✓" if v == panel[stat] else f"✗(M1={v})"
            if v == panel[stat]: ok += 1
            print(f"  {label} {stat:14s} 实测{panel[stat]:4d}  M1 {hit}")
    print(f"  → M1 终局命中 {ok}/12")


def _unused_placeholder():
    pass


if __name__ == "__main__":
    main()
    print()
    print("F. 终局模型 M1（火红尾=库对照后）：")
    final_model_check()

# ════════════════════════════════════════════════════════════════════
# G/H（2026-10-25 三批 · 霹雳迪迪 12 点 × 3 星段 + 速度模型网格）
# ════════════════════════════════════════════════════════════════════
PILI_RACES = {"hp": 104, "attack": 119, "magic_attack": 139, "speed": 130, "defense": 65, "magic_defense": 133}
PILI_NATURE = {"speed": 0.2, "attack": -0.1}  # 加速度减物攻
PILI_RAW = {"magic_attack": 8, "magic_defense": 8, "speed": 8}
# (等级, 星, 面板 生命/物攻/魔攻/速度/物防/魔防) —— 用户实测
PILI_PANELS = [
    (48, 0, {"hp": 210, "attack": 114, "magic_attack": 150, "speed": 156, "defense": 74, "magic_defense": 144}),
    (49, 0, {"hp": 213, "attack": 115, "magic_attack": 152, "speed": 157, "defense": 74, "magic_defense": 144}),
    (50, 0, {"hp": 216, "attack": 116, "magic_attack": 153, "speed": 160, "defense": 75, "magic_defense": 147}),
    (51, 0, {"hp": 219, "attack": 117, "magic_attack": 154, "speed": 161, "defense": 76, "magic_defense": 148}),
    (51, 1, {"hp": 239, "attack": 127, "magic_attack": 168, "speed": 178, "defense": 86, "magic_defense": 162}),
    (52, 1, {"hp": 242, "attack": 128, "magic_attack": 170, "speed": 180, "defense": 86, "magic_defense": 164}),
    (53, 1, {"hp": 245, "attack": 130, "magic_attack": 171, "speed": 181, "defense": 87, "magic_defense": 165}),
    (54, 1, {"hp": 248, "attack": 131, "magic_attack": 173, "speed": 184, "defense": 88, "magic_defense": 167}),
    (54, 2, {"hp": 268, "attack": 141, "magic_attack": 187, "speed": 201, "defense": 98, "magic_defense": 181}),
    (55, 2, {"hp": 271, "attack": 142, "magic_attack": 189, "speed": 204, "defense": 98, "magic_defense": 182}),
    (56, 2, {"hp": 274, "attack": 142, "magic_attack": 190, "speed": 205, "defense": 99, "magic_defense": 184}),
    (57, 2, {"hp": 278, "attack": 143, "magic_attack": 192, "speed": 207, "defense": 100, "magic_defense": 185}),
]


def pili_check():
    """G：霹雳迪迪非速度维 12 点 × 5 维 = 60 项逐点核对（现行 H0 实现）。"""
    ok = 0
    bad = []
    for lv, star, panel in PILI_PANELS:
        for stat in ["hp", "attack", "magic_attack", "defense", "magic_defense"]:
            fiv = PILI_RAW.get(stat, 0) * (star + 1)
            m = PILI_NATURE.get(stat, 0)
            v = stat_h0(PILI_RACES[stat], fiv, lv, star, m, stat == "hp")
            if v == panel[stat]:
                ok += 1
            else:
                bad.append(f"L{lv}{star}星 {stat}: 公式{v} vs 实测{panel[stat]}")
    print(f"  非速度维 5×12=60 项：命中 {ok}/60")
    for b in bad[:8]:
        print("   ", b)


def speed_grid():
    """H：速度模型网格暴力拟合（全部速度样本：霹雳迪迪12点 + 火红尾2点）。"""
    points = [(lv, star, panel["speed"]) for lv, star, panel in PILI_PANELS]
    points += [(31, 0, 100), (31, 1, 112)]  # 火红尾（R100, raw 0, 速度↑）
    fires = {"race": 100, "raw": 0}

    def speed_pred(race, raw, lv, star, m, growth_before, fiv_mode, round_inner):
        # fiv_mode: "std"=raw(s+1) / "plus2s"=raw(s+1)+2s / "flat10"=raw+10s
        if fiv_mode == "std":
            fiv = raw * (star + 1)
        elif fiv_mode == "plus2s":
            fiv = raw * (star + 1) + 2 * star
        else:
            fiv = raw + 10 * star
        exact = R((2 * race + fiv) * (lv + 50), 200) + 10
        g = 10 * star
        if round_inner:
            b = ue4_round(exact)
            return ue4_round(R(b) * (1 + R(m))) + (0 if growth_before else g) if not growth_before else ue4_round(R(b + g) * (1 + R(m)))
        # 不取整直乘
        return ue4_round(exact * (1 + R(m))) + (0 if growth_before else g)

    results = []
    for m in [R(12, 10), R(11, 10)]:
        for gb in [False, True]:
            for fm in ["std", "plus2s", "flat10"]:
                for ri in [True, False]:
                    hits = 0
                    total = 0
                    for lv, star, obs in points:
                        if lv == 31:
                            race, raw = fires["race"], fires["raw"]
                        else:
                            race, raw = 130, 8
                        total += 1
                        if speed_pred(race, raw, lv, star, m, gb, fm, ri) == obs:
                            hits += 1
                    results.append((f"m={float(m):.1f} 成长{'前' if gb else '后'} fiv={fm} 内取整={ri}", hits, total))
    results.sort(key=lambda x: -x[1])
    print("  速度模型网格（14 点全样本，霹雳迪迪R130raw8 + 火红尾R100raw0）：")
    for name, hits, total in results[:8]:
        print(f"    {name}: {hits}/{total}")
    # 差距模式报告（相对现行 H0/std 的 gap 序列）
    print("  现行实现 vs 实测 gap（面板 − 公式）：")
    for label, race, raw, pts in [
        ("霹雳迪迪", 130, 8, [(lv, star, panel["speed"]) for lv, star, panel in PILI_PANELS]),
        ("火红尾", 100, 0, [(31, 0, 100), (31, 1, 112)]),
    ]:
        gaps = []
        for lv, star, obs in pts:
            fiv = raw * (star + 1)
            v = stat_h0(race, fiv, lv, star, 0.2, False)
            gaps.append(f"L{lv}{star}星:{obs - v:+d}")
        print(f"    {label}: {' '.join(gaps)}")


if __name__ == "__main__":
    main()
    print()
    print("F. 终局模型 M1（火红尾=库对照后）：")
    final_model_check()
    print()
    print("G. 霹雳迪迪 12 点非速度维核对（H0 现行实现）：")
    pili_check()
    print()
    print("H. 速度模型网格：")
    speed_grid()

# ════════════════════════════════════════════════════════════════════
# I（2026-10-25 七批 · 玳塔四星连 / 火神 / 迪莫 / 霹雳迪迪资质页截图）
# ════════════════════════════════════════════════════════════════════
# 截图数据（面板 + 每维资质 + 每维成长值同屏，最可信来源）
DAITA = dict(races=(127,47,107,72,116,50), raw=(7,8,0,0,9,0),
             nat={'hp':R(1,5),'attack':R(-1,10)}, lv=60,
             panels=[(321,59,128,89,143,65),(354,74,138,99,158,75),
                     (387,88,148,109,172,85),(420,101,158,119,187,95)])
HUOSHEN = dict(races=(117,139,61,94,72,130), raw=(0,0,8,7,8,0),
               nat={'hp':R(-1,10),'defense':R(1,5)}, lv=60, panel=(322,203,135,190,147,193))
STATS6=['hp','attack','magic_attack','defense','magic_defense','speed']

def report_field():
    print('  【玳塔】L60 四连（种族 127/47/107/72/116/50，个体 7/8/0/0/9/0，性格 生命↑物攻↓）')
    for star, panel in enumerate(DAITA['panels']):
        devs=[]
        for i, st in enumerate(STATS6):
            fiv = DAITA['raw'][i]*(star+1)
            v = stat_h0(DAITA['races'][i], fiv, 60, star, DAITA['nat'].get(st,0), st=='hp')
            if v != panel[i]: devs.append(f'{st}{panel[i]-v:+d}')
        print(f'    {star}星: {"全中" if not devs else "偏差 " + " ".join(devs)}')
    print('  【火神】L60（成长值截图 40/80 → 成长等级 40 = 4星，非3星）：')
    devs=[]
    for i, st in enumerate(STATS6):
        fiv = HUOSHEN['raw'][i]*5
        v = stat_h0(HUOSHEN['races'][i], fiv, 60, 4, HUOSHEN['nat'].get(st,0), st=='hp')
        if v != HUOSHEN['panel'][i]: devs.append(f'{st}{HUOSHEN["panel"][i]-v:+d}')
    print(f'    偏差: {"无" if not devs else " ".join(devs)}  ← 物防(性格↑) −5')
    print('  【规律归纳】')
    print('    (a) 性格↑ 维成长值 −5：迪莫生命(80→75)、火神物防(40→35) 两例精确吻合')
    print('    (b) .5 边界偶发 +1：玳塔物攻(70.5/67.5)、魔防、迪莫魔攻(125.5) → 方向与用户 f32 假设一致')
    print('    (c) 玳塔 HP 系统性偏低（−29/−24/−18/−12，每星 +6）→ 单独异常，待归因（疑 HP 维资质/命格）')

if __name__ == "__main__":
    pass