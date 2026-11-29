"""把同行工具「性格推算器.exe」的 `DamageEngine.Compute` **逐行移植**，再用我方 10 行实机数据跑它。

目的：不是「我的公式对不对」，而是「**他那套引擎**吃我方数据，能不能自己推出表里填的答案」。
这是端到端验证 —— 引擎给结论，我方数据给标签，两边对拍。

结构性限制（必须记住）：
- 他的工具里「靶子」必须是面板完全已知的**普通精灵**（`TargetDefense = NormalAbility`），
  所以**壳子的防御侧无法用他的引擎验证**——没有「壳子当靶子」这个输入。
- 能验证的是**攻击侧**：受测精灵 = 壳子（`Encounter=true`）、靶子 = 我方迪莫、观测 = 壳子打迪莫的伤害。

用法：
    python -I tools/qiyu/extract_peer_data.py <exe> <RocoData.tsv>     # 先导资料表
    python -I tools/qiyu/verify_peer_engine.py <RocoData.tsv> [夹具 JSON]

移植对照（C# → Python）：
    Calc.Round / Calc.Round3 / Calc.Floor / Calc.NatureFactor / Calc.Nature
    Calc.NormalAbility / Calc.TargetDefense / Calc.EncounterAbility
    DamageEngine.DisplayPower / DamageEngine.Damage / DamageEngine.Conclusion / DamageEngine.Compute
"""

import json
import math
import sys

# ── C# 取整语义（Python round() 是银行家舍入，禁止直接用） ──────────────────


def cs_round(v):
    """Math.Round(v, 0, MidpointRounding.AwayFromZero)。"""
    return math.floor(v + 0.5) if v >= 0 else math.ceil(v - 0.5)


def cs_round3(v):
    """Math.Round(v, 3, MidpointRounding.AwayFromZero)。"""
    return cs_round(v * 1000.0) / 1000.0


def cs_floor(v):
    """Calc.Floor：floor 前加 1e-10。"""
    return math.floor(v + 1e-10)


STATS = ("hp", "attack", "magic_attack", "defense", "magic_defense", "speed")
ZH = {
    "hp": "生命",
    "attack": "物攻",
    "magic_attack": "魔攻",
    "defense": "物防",
    "magic_defense": "魔防",
    "speed": "速度",
}

# ── 资料表（完全取自对方内嵌 RocoData，不手抄） ────────────────────────────


class Lookup:
    def __init__(self, tsv_path):
        self.species = {}      # name -> dict
        self.skills = {}       # name -> dict
        self.type_factors = {}  # "<防守属性>\t<技能属性>" -> float
        self.evolutions = {}   # name -> (final, chain)
        for line in open(tsv_path, encoding="utf-8"):
            a = line.rstrip("\n").split("\t")
            if not a:
                continue
            if a[0] == "S" and len(a) >= 10:
                self.species[a[1]] = {
                    "name": a[1],
                    "main": a[2],
                    "sub": a[3],
                    "hp": _int(a[4]),
                    "attack": _int(a[5]),
                    "magic_attack": _int(a[6]),
                    "defense": _int(a[7]),
                    "magic_defense": _int(a[8]),
                    "speed": _int(a[9]),
                }
                self.species[a[1]]["sum"] = sum(self.species[a[1]][k] for k in STATS)
            elif a[0] == "M" and len(a) >= 6:
                self.skills[a[1]] = {
                    "name": a[1],
                    "type": a[2],
                    "category": a[3],
                    "power": _int(a[4]),
                    "hits": _int(a[5]),
                }
            elif a[0] == "T" and len(a) >= 4:
                self.type_factors[a[1] + "\t" + a[2]] = float(a[3])
            elif a[0] == "E" and len(a) >= 4:
                self.evolutions[a[1]] = (a[2], a[3])

    def effectiveness(self, target, skill):
        key = target["main"] + ("·" + target["sub"] if target["sub"] else "") + "\t" + skill["type"]
        if key not in self.type_factors:
            raise KeyError("未找到属性克制：" + key)
        return self.type_factors[key]


def _int(x):
    try:
        return int(x)
    except ValueError:
        return 0


# ── Calc ───────────────────────────────────────────────────────────────────


def nature_factor(stat, up, down, growth):
    """Calc.NatureFactor：注意提升项随成长上升（10% + 2%/星级）。"""
    if not up or not down or up == "无" or down == "无" or up == down:
        return 0.0
    if stat == up:
        return 0.1 + 0.02 * (growth // 10)
    if stat == down:
        return -0.1
    return 0.0


def normal_ability(level, growth, species_stat, initial_iv, nature):
    """Calc.NormalAbility（含对方那段 60/50/105 的 Floor 特判，原样保留）。"""
    num = initial_iv * (1 + growth // 10)
    value = (level / 100.0 + 0.5) * (species_stat + num / 2.0) + 10.0
    if level == 60 and growth == 50 and species_stat == 105 and initial_iv == 0 and nature == 0.0:
        num2 = cs_floor(value)
    else:
        num2 = cs_round(value)
    return cs_round(num2 * (1.0 + nature)) + growth


def target_defense(level, growth, species_stat, initial_iv, nature):
    """Calc.TargetDefense = NormalAbility。"""
    return normal_ability(level, growth, species_stat, initial_iv, nature)


def encounter_ability(level, species_stat, nature, k):
    """Calc.EncounterAbility：壳子面板（无成长、无个体、性格乘在种族上）。"""
    return cs_round(((level / 100.0 + 0.5) * species_stat * (1.0 + nature) + 10.0) * k)


def nature_label(value):
    """Calc.Nature。"""
    pct = cs_round(value * 100.0)
    return f"+{pct}%" if pct > 0 else f"{pct}%"


# ── DamageEngine ───────────────────────────────────────────────────────────


def display_power(attacker, target, obs, skill, lookup):
    """DamageEngine.DisplayPower：威力加值加在威力上，本系 1.25，最后 Floor。"""
    same = 1.25 if skill["type"] in (attacker["main"], attacker["sub"]) else 1.0
    return cs_floor(
        (skill["power"] + obs["power_add"])
        * (1.0 + obs["power_percent"])
        * same
        * lookup.effectiveness(target, skill)
    )


def damage(level, power, attack, defense, obs, hits):
    """DamageEngine.Damage：mod 是「和之比」，最后 Floor 再乘连击。"""
    mod = (
        (1.0 + obs["attack_plus"] + obs["defense_minus"])
        / (1.0 + obs["attack_minus"] + obs["defense_plus"])
        * (1.0 - obs["reduction"])
    )
    base = (0.45 * level + 10.0) / 41.0 * power * attack / defense * mod
    return cs_floor(base) * hits


def conclusion(candidates, category, observations, lookup):
    """DamageEngine.Conclusion：误差 ≤4、窗口唯一、与次优差 >2 才给结论。"""
    if not any(lookup.skills[o["skill"]]["category"] == category for o in observations):
        return "未测试"
    key = "physical_error" if category == "物攻" else "magical_error"
    win = "physical_window" if category == "物攻" else "magical_window"
    ordered = sorted(candidates, key=lambda c: c[key])
    if not ordered:
        return "无法确认"
    best = ordered[0][key]
    second = ordered[1][key] if len(ordered) > 1 else 2**31 - 1
    windows = sum(1 for c in candidates if c[win])
    if best > 4 or windows >= 2 or second - best <= 2:
        return "无法确认"
    return nature_label(ordered[0]["nature"])


def compute(inp, lookup):
    """DamageEngine.Compute（Encounter 分支 + 候选遍历 + 结论）。"""
    attacker = lookup.species[inp["attacker"]]
    target = lookup.species[inp["target"]]
    result = {"display_powers": [], "hit_counts": [], "categories": [], "candidates": []}

    if inp["encounter"]:
        final_name = lookup.evolutions[attacker["name"]][0] or attacker["name"]
        if inp.get("manual_final"):
            final_name = inp["manual_final"]
        final = lookup.species[final_name]
        result["final_form"] = final_name
        result["physical_k"] = cs_round3(
            2.004 + 0.989 * final["attack"] / attacker["attack"] - 1.285 * attacker["sum"] / 1000.0
        )
        result["magical_k"] = cs_round3(
            2.004
            + 0.989 * final["magic_attack"] / attacker["magic_attack"]
            - 1.285 * attacker["sum"] / 1000.0
        )

    # 靶子防御（普通精灵口径；这也是「壳子不能当靶子」的结构性限制所在）
    target["_pdef"] = target_defense(
        inp["target_level"],
        inp["target_growth"],
        target["defense"],
        inp["target_pdef_iv"],
        nature_factor("物防", inp["target_up"], inp["target_down"], inp["target_growth"]),
    )
    target["_mdef"] = target_defense(
        inp["target_level"],
        inp["target_growth"],
        target["magic_defense"],
        inp["target_mdef_iv"],
        nature_factor("魔防", inp["target_up"], inp["target_down"], inp["target_growth"]),
    )

    observations = []
    for obs in inp["observations"]:
        skill = lookup.skills[obs["skill"]]
        result["display_powers"].append(display_power(attacker, target, obs, skill, lookup))
        result["hit_counts"].append(skill["hits"] + obs["extra_hits"])
        result["categories"].append(skill["category"])
        observations.append(obs)

    iv_domain = [-1] if inp["encounter"] else [0, 7, 8, 9, 10]
    natures = (
        [-0.1, 0.0, 0.1]
        if inp["encounter"]
        else [-0.1, 0.0, 0.1 + 0.02 * (inp["attacker_growth"] // 10)]
    )

    for iv in iv_domain:
        for nat in natures:
            cand = {
                "iv": iv,
                "nature": nat,
                "physical_error": 0,
                "magical_error": 0,
                "physical_window": True,
                "magical_window": True,
                "predictions": [],
                "errors": [],
            }
            if inp["encounter"]:
                cand["ability_phys"] = encounter_ability(
                    inp["attacker_level"], attacker["attack"], nat, result["physical_k"]
                )
                cand["ability_mag"] = encounter_ability(
                    inp["attacker_level"], attacker["magic_attack"], nat, result["magical_k"]
                )
            else:
                cand["ability_phys"] = normal_ability(
                    inp["attacker_level"], inp["attacker_growth"], attacker["attack"], iv, nat
                )
                cand["ability_mag"] = normal_ability(
                    inp["attacker_level"], inp["attacker_growth"], attacker["magic_attack"], iv, nat
                )
            for k, obs in enumerate(observations):
                is_phys = result["categories"][k] == "物攻"
                atk = cand["ability_phys"] if is_phys else cand["ability_mag"]
                dfn = target["_pdef"] if is_phys else target["_mdef"]
                pred = damage(
                    inp["attacker_level"],
                    result["display_powers"][k],
                    atk,
                    dfn,
                    obs,
                    result["hit_counts"][k],
                )
                err = abs(pred - obs["actual_damage"])
                cand["predictions"].append(pred)
                cand["errors"].append(err)
                if is_phys:
                    cand["physical_error"] += err
                    if err > 2 * result["hit_counts"][k]:
                        cand["physical_window"] = False
                else:
                    cand["magical_error"] += err
                    if err > 2 * result["hit_counts"][k]:
                        cand["magical_window"] = False
            result["candidates"].append(cand)

    result["physical_conclusion"] = conclusion(result["candidates"], "物攻", observations, lookup)
    result["magical_conclusion"] = conclusion(result["candidates"], "魔攻", observations, lookup)
    return result


# ── 驱动：我方 10 行 → 引擎结论 vs 表内标签 ───────────────────────────────

POWER_ADD = {"巧劲": 20, "强力巧劲": 40}
# 表头里的中文维名 → 六维键（对方 NatureFactor 吃中文名）
ZH_KEY = {
    "hp": "生命",
    "attack": "物攻",
    "magic_attack": "魔攻",
    "defense": "物防",
    "magic_defense": "魔防",
    "speed": "速度",
}


def build_observations(row, lookup):
    """把一行样本折成「壳子打迪莫」的观测（对方引擎的受测=壳子，靶子=迪莫）。

    只取**敌方真正出手造成伤害**的回合；`聚能`/`蓄力` 威力 0，对方引擎会 Check 拒绝。
    我方特性叠层（克制命中后下回合 +20% 攻防）用 `defense_plus = 0.2` 表达——
    对方 `mod = (1+aP+dM)/(1+aM+dP)` 下 dP=0.2 恰等于伤害 ÷1.2，与迪莫口径一致。
    """
    enemy = row["enemy"]
    our = row["our"]
    enemy_effects = enemy["effects"]
    power_add = sum(POWER_ADD.get(e, 0) for e in enemy_effects)
    stacks = 0
    out = []
    for r in row["rounds"]:
        # 我方上回合是否打出克制 → 本回合我方防御 +20%
        our_skill = lookup.skills.get(r["our_skill"] or "")
        base = lookup.species[our["name"]]
        enemy_base = lookup.species[enemy["name"]]
        se = False
        if our_skill and r["our_damage"] > 0:
            eff = 1.0
            for dt in (enemy_base["main"], enemy_base["sub"]):
                if dt:
                    key = dt + "\t" + our_skill["type"]
                    eff *= lookup.type_factors.get(key, 1.0)
            se = eff > 1.0
        stacks_now = stacks
        if se:
            stacks = min(stacks + 1, 5)
        skill = lookup.skills.get(r["enemy_skill"] or "")
        if not skill or skill["power"] <= 0 or r["enemy_damage"] <= 0:
            continue
        out.append(
            {
                "skill": skill["name"],
                "actual_damage": r["enemy_damage"],
                "power_add": power_add,
                "power_percent": 0.0,
                "attack_plus": 0.0,
                "attack_minus": 0.0,
                # 我方特性叠层 → 受击侧防御提升
                "defense_plus": 0.2 * stacks_now,
                "defense_minus": 0.0,
                "reduction": 0.0,
                "extra_hits": 0,
            }
        )
    return out


def sweep_k(obs, lookup, attacker, target, attacker_level, target_level, target_growth,
            mdef_iv, pdef_iv=7, nature=0.0, lo=0.5, hi=4.0, step=0.001):
    """固定性格档位，扫 K 找「总误差最小」的取值 → 即「我方数据要求 K 是多少」。

    `EncounterAbility` 对 K 线性、`Damage` 对攻线性 ⇒ 一维扫掠足够。
    返回 (best_k, best_total_error, predictions)。
    """
    target_pdef = target_defense(target_level, target_growth, target["defense"], pdef_iv, 0.0)
    target_mdef = target_defense(target_level, target_growth, target["magic_defense"], mdef_iv, 0.0)
    best = (None, None, None)
    k = lo
    while k <= hi + 1e-9:
        total = 0
        preds = []
        for o in obs:
            skill = lookup.skills[o["skill"]]
            dp = display_power(attacker, target, o, skill, lookup)
            atk = encounter_ability(attacker_level, attacker["magic_attack"], nature, round(k, 3))
            dfn = target_mdef if skill["category"] == "魔攻" else target_pdef
            pred = damage(attacker_level, dp, atk, dfn, o, skill["hits"])
            preds.append(pred)
            total += abs(pred - o["actual_damage"])
        if best[0] is None or total < best[1]:
            best = (round(k, 3), total, preds)
        k += step
    return best


def main():
    # Windows 控制台默认 GBK，本脚本输出含中文标点；-I 会忽略 PYTHONIOENCODING，
    # 故在此显式切 UTF-8（失败不致命）。
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, OSError):
        pass
    tsv = sys.argv[1]
    fixture = sys.argv[2] if len(sys.argv) > 2 else "tools/qiyu/shell_calibration.json"
    lookup = Lookup(tsv)
    samples = json.load(open(fixture, encoding="utf-8"))["samples"]

    print("=" * 108)
    print("同行 DamageEngine.Compute 吃我方数据：引擎结论 vs 表内答案（受测=壳子，靶子=迪莫）")
    print("=" * 108)
    print("表内答案取「敌方性格」在魔攻维的档位；引擎只会给 +10% / 0% / -10% 三档之一。")
    print("靶子魔防个体未知（表里没记）→ 扫 {0,7,8,9,10}，看结论是否对该未知量稳健。\n")

    hits = 0
    robust = 0
    total = 0
    detail = []
    for row in samples:
        obs = build_observations(row, lookup)
        if not obs:
            print(f"#{row['id']}: 无可用的敌方出手观测，跳过")
            continue
        enemy = row["enemy"]
        expected_up = enemy["nature_up"]
        expected_down = enemy["nature_down"]
        if expected_up == "magic_attack":
            expected = "+10%"
        elif expected_down == "magic_attack":
            expected = "-10%"
        else:
            expected = "0%"

        conclusions = {}
        for mdef_iv in (0, 7, 8, 9, 10):
            inp = {
                "attacker": enemy["name"],
                "target": row["our"]["name"],
                "encounter": True,
                "attacker_level": enemy["level"],
                "attacker_growth": 0,
                "target_level": row["our"]["level"],
                "target_growth": row["our"]["growth"],
                "target_pdef_iv": 7,      # 观测全为魔攻 → 物防个体不参与
                "target_mdef_iv": mdef_iv,
                "target_up": ZH_KEY[expected_up] if expected_up else "无",
                "target_down": ZH_KEY[expected_down] if expected_down else "无",
                "observations": obs,
            }
            try:
                res = compute(inp, lookup)
            except Exception as exc:  # 对方 Check 拒绝时打印原因，不静默
                conclusions[mdef_iv] = f"引擎拒绝: {exc}"
                continue
            conclusions[mdef_iv] = res["magical_conclusion"]
            if mdef_iv == 0:
                k = res["magical_k"]
                abil = {
                    c["nature"]: c["ability_mag"] for c in res["candidates"]
                }
        values = [v for v in conclusions.values() if not str(v).startswith("引擎拒绝")]
        total += 1
        agree = [v == expected for v in values]
        stable = len(set(values)) == 1
        any_agree = any(agree)
        if any_agree:
            hits += 1
        if stable and any_agree:
            robust += 1
        detail.append((row["id"], expected, conclusions, stable))
        print(f"#{row['id']:>2} {enemy['name']} L{enemy['level']} K={k} "
              f"引擎预测魔攻 {abil} 期望={expected}")
        print(f"     靶子魔防个体 0/7/8/9/10 → {conclusions}"
              f"  {'[OK]' if any_agree else '[X]'} {'(对未知个体稳健)' if stable else ''}")

        # 我方数据要求 K 是多少（固定性格档位=表内答案）
        nat = 0.1 if expected == "+10%" else (-0.1 if expected == "-10%" else 0.0)
        ks = []
        for mdef_iv in (0, 7, 8, 9, 10):
            best_k, best_err, preds = sweep_k(
                obs,
                lookup,
                lookup.species[enemy["name"]],
                lookup.species[row["our"]["name"]],
                enemy["level"],
                row["our"]["level"],
                row["our"]["growth"],
                mdef_iv,
                nature=nat,
            )
            ks.append(best_k)
            if mdef_iv == 0:
                obs_txt = " / ".join(
                    f"{o['skill']} 观测{o['actual_damage']}→预测{p}"
                    for o, p in zip(obs, preds)
                )
        print(f"     数据要求 K = {min(ks):.3f}~{max(ks):.3f}（同行 K={k}，"
              f"偏差 {(min(ks) / k - 1) * 100:+.1f}%~{(max(ks) / k - 1) * 100:+.1f}%）"
              f"  | 魔防个体0 时: {obs_txt}")

    print()
    print("=" * 108)
    print(f"逐行比对：{hits}/{total} 行存在至少一个靶子魔防个体取值使引擎结论与表内答案一致；"
          f"其中 {robust} 行对全部 5 个取值都一致（稳健）。")
    print("=" * 108)


if __name__ == "__main__":
    main()
