# -*- coding: utf-8 -*-
"""
build_dataset.py
================
把 B站 UP「爱心尾巴」的 6 维评分（文案顶部一行 + 引言段总分）与
loy_showdown 项目真实数据（种族值 / 类型 / 技能池 / 特性文本）合并成
一份可供回归的训练集。

数据源（纯 JSON，绕开加密的 SQLite）：
  - 文案目录 : score_dir/*.txt        （文件名=宠物中文名）
  - 宠物数据 : assets/seed_data/pets.json
  - 技能数据 : assets/seed_data/skills.json
  - 克制表   : assets/seed_data/type_chart.json

输出：
  - scores.json    : {pet_name: {输出,耐久,速度,特性,属性,技能,综合}}
  - features.json  : {pet_name: {raw features...}}
  - dataset.csv    : 合并后的标签+特征表

特征说明（原始值，回归时再做线性组合）：
  种族值：hp / atk / matk / def / mdef / spd
  输出候选：out_max = max(atk, matk)
  耐久候选：tank_raw = hp + def + mdef
  属性：from type_chart -> 抗性数 - 弱点数 (def_adv)
  技能池聚合：skill_max_power / skill_best_priority / skill_min_cost /
              skill_stab_power (本系最高威力) / skill_functional_count
  特性：trait_text（用于后续 rubric）

注意：脚本只做"抽取+对齐"，不拟合任何权重。拟合在 regression.py。
"""
import json
import os
import re
import csv

# ---- 路径（Windows 形式，D: 盘）----
# 默认：脚本所在目录的输出（portable）。如需自定义，通过环境变量覆盖。
import os as _os
_THIS = _os.path.dirname(_os.path.abspath(__file__))
ROOT = "D:/VScodeWorkspace"
PROJECT = _os.path.join(ROOT, "loy_showdown")
SCORE_DIR = _os.environ.get("UP_SCORE_TXT_DIR", "D:/VScodeWorkspace/01-临时/评价体系6维截图")
SEED = _os.path.join(PROJECT, "assets", "seed_data")
OUT = _os.environ.get("UP_SCORE_OUT_DIR", _THIS)

DIM_ORDER = ["输出", "耐久", "速度", "特性", "属性", "技能"]  # 文案顶部顺序

# 文案文件名 <-> 项目 pet_name 的别名映射（笔误/异体字符）
ALIAS = {
    "圣剑-X": "圣剑-Ⅹ",      # 罗马数字 Ⅹ vs 字母 X
    "爆炎喷喷": "爆焰喷喷",   # 炎 vs 焰
}


def parse_scores():
    """扫描文案目录，抽取每只宠的 6 维 + 综合分。"""
    scores = {}
    if not os.path.isdir(SCORE_DIR):
        print("[warn] 文案目录不存在:", SCORE_DIR)
        return scores
    for fn in sorted(os.listdir(SCORE_DIR)):
        if not fn.endswith(".txt"):
            continue
        name = fn[:-4]
        txt = open(os.path.join(SCORE_DIR, fn), encoding="utf-8").read()
        # 顶部一行：输出120分，耐久150分，...
        top = txt.split("\n", 1)[0]
        dims = {}
        for dim in DIM_ORDER:
            m = re.search(r"%s\s*(\d{1,3})" % re.escape(dim), top)
            if m:
                dims[dim] = int(m.group(1))
        # 综合分：总分 / 综合分 / 评分
        mtotal = re.search(r"(?:总分|综合分|评分|总体|综合评价)\D{0,5}(\d{1,3})", txt)
        total = int(mtotal.group(1)) if mtotal else None
        if len(dims) == 6:
            rec = dict(dims)
            rec["综合"] = total
            scores[name] = rec
        else:
            print("[warn] 跳过 %s : 仅解析到 %d 维 (%s)" % (name, len(dims), dims))
    return scores


def load_project_data():
    """加载 pets / skills / type_chart。"""
    pets_raw = json.load(open(os.path.join(SEED, "pets.json"), encoding="utf-8"))
    skills_raw = json.load(open(os.path.join(SEED, "skills.json"), encoding="utf-8"))
    # pets.json 结构: {"pets": [ {name, forms:[...]}, ... ]}
    pets_list = pets_raw.get("pets", pets_raw) if isinstance(pets_raw, dict) else pets_raw
    # skills.json 结构: {"skills": [ {id, name, power, priority, cost, type, category, ...}, ... ]}
    skills_list = skills_raw.get("skills", skills_raw) if isinstance(skills_raw, dict) else skills_raw
    # 建立 skill_id -> skill 的索引
    skill_by_id = {}
    for s in skills_list:
        sid = s.get("id") or s.get("game_skill_id")
        if sid is not None:
            skill_by_id[sid] = s
    # 加载克制表
    type_chart = {}
    tc_path = os.path.join(SEED, "type_chart.json")
    if os.path.exists(tc_path):
        tcr = json.load(open(tc_path, encoding="utf-8"))
        # 兼容多种结构
        if isinstance(tcr, dict):
            type_chart = tcr.get("chart") or tcr.get("matchups") or tcr
    return pets_list, skill_by_id, type_chart


def compute_type_advantage(types, type_chart):
    """基于克制表，计算 (抗性数 - 弱点数)。
    type_chart 期望结构: { atk_type: { def_type: multiplier } }
    抗性 = multiplier < 1 的 def_type 数；弱点 = multiplier > 1 数。
    """
    adv = 0
    if not isinstance(type_chart, dict):
        return 0
    for t in types:
        if not t:
            continue
        row = type_chart.get(t)
        if not isinstance(row, dict):
            continue
        for _, mult in row.items():
            try:
                m = float(mult)
            except (ValueError, TypeError):
                continue
            if m < 1.0:
                adv += 1
            elif m > 1.0:
                adv -= 1
    return adv


def build_features(pets_list, skill_by_id, type_chart):
    """为每只宠物抽取原始特征。"""
    feats = {}
    for p in pets_list:
        pname = p.get("name") or p.get("pet_name")
        if not pname:
            continue
        forms = p.get("forms", [])
        if not forms:
            continue
        # 取默认形态（form_name 为空）或第一个
        form = None
        for f in forms:
            if not f.get("form_name"):
                form = f
                break
        if form is None:
            form = forms[0]

        base = form.get("base_stats", {}) or {}
        hp = base.get("hp", 0) or 0
        atk = base.get("attack", 0) or 0
        matk = base.get("magic_attack", 0) or 0
        defense = base.get("defense", 0) or 0
        mdef = base.get("magic_defense", 0) or 0
        spd = base.get("speed", 0) or 0

        pt = form.get("primary_type")
        st = form.get("secondary_type")

        # 技能池聚合
        skills = form.get("skills", []) or []
        pows, pris, costs, stab_pow, func_count = [], [], [], 0, 0
        pet_types = [t for t in (pt, st) if t]

        def safe_int(v):
            if v is None:
                return 0
            if isinstance(v, dict):
                return int(v.get("value", 0) or 0)
            try:
                return int(v)
            except (ValueError, TypeError):
                return 0

        for sref in skills:
            sid = sref.get("skill_id")
            s = skill_by_id.get(sid)
            if not s:
                continue
            pw = safe_int(s.get("power"))
            pr = safe_int(s.get("priority"))
            co_raw = s.get("cost")
            co = safe_int(co_raw.get("base") if isinstance(co_raw, dict) else co_raw)
            cat = s.get("category")
            stype = s.get("type")
            if pw:
                pows.append(pw)
                if stype in pet_types:
                    stab_pow = max(stab_pow, pw)
            if pr:
                pris.append(pr)
            if co is not None:
                costs.append(co)
            # 功能技：非纯攻击（status/defense）或带 burst/combo/interrupt
            if cat in ("status", "defense") or s.get("is_interrupt") or s.get("has_burst") \
                    or s.get("is_combo") or s.get("has_additional_effects"):
                func_count += 1

        trait_text = ""
        trait = form.get("trait")
        if isinstance(trait, dict):
            trait_text = trait.get("name", "") + " " + trait.get("description", "")
        elif isinstance(trait, str):
            trait_text = trait

        feats[pname] = {
            "hp": hp, "atk": atk, "matk": matk, "def": defense,
            "mdef": mdef, "spd": spd,
            "out_max": max(atk, matk),
            "tank_raw": hp + defense + mdef,
            "primary_type": pt, "secondary_type": st,
            "type_adv": compute_type_advantage(pet_types, type_chart),
            "skill_max_power": max(pows) if pows else 0,
            "skill_best_priority": max(pris) if pris else 0,
            "skill_min_cost": min(costs) if costs else 0,
            "skill_stab_power": stab_pow,
            "skill_functional_count": func_count,
            "skill_count": len(skills),
            "trait_text": trait_text.strip(),
        }
    return feats


def main():
    os.makedirs(OUT, exist_ok=True)
    scores = parse_scores()
    pets_list, skill_by_id, type_chart = load_project_data()
    feats = build_features(pets_list, skill_by_id, type_chart)

    # 对齐（含别名解析）
    matched, missing_score, missing_feat = [], set(), set()
    resolved = {}  # 文案名 -> 使用的项目名
    for name in scores:
        proj = ALIAS.get(name, name)
        if proj in feats:
            resolved[name] = proj
            matched.append(name)
        else:
            missing_feat.add(name)
    for name in feats:
        if name not in scores and name not in ALIAS.values():
            missing_score.add(name)

    # 输出 scores.json
    json.dump(scores, open(os.path.join(OUT, "scores.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    # 输出 features.json
    json.dump(feats, open(os.path.join(OUT, "features.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)

    # 输出 dataset.csv
    fields = (["pet_name"] + DIM_ORDER + ["综合"]
              + ["hp", "atk", "matk", "def", "mdef", "spd", "out_max", "tank_raw",
                 "primary_type", "secondary_type", "type_adv", "skill_max_power",
                 "skill_best_priority", "skill_min_cost", "skill_stab_power",
                 "skill_functional_count", "skill_count", "trait_text"])
    csv_path = os.path.join(OUT, "dataset.csv")
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        for name in sorted(scores.keys()):
            row = {"pet_name": name}
            row.update(scores[name])
            proj = resolved.get(name, name)
            if proj in feats:
                ff = feats[proj]
                skip = ("pet_name", "输出", "耐久", "速度", "特性", "属性", "技能", "综合")
                for k in fields:
                    if k in skip:
                        continue
                    row[k] = ff.get(k, "")
            w.writerow(row)

    print("=== 结果 ===")
    print("匹配到 %d 只 (文案∩项目数据)" % len(matched))
    print("有文案但项目无数据: %s" % (sorted(missing_feat) or "无"))
    print("有项目数据但无文案: %s" % (sorted(missing_score) or "无"))
    print("输出文件:")
    print("  scores.json")
    print("  features.json")
    print("  dataset.csv  (%d 行)" % len(scores))
    # 调试输出前 3 只
    for name in sorted(scores.keys())[:3]:
        print("--- %s ---" % name)
        print("  分数:", scores[name])
        if name in feats:
            print("  特征:", {k: feats[name][k] for k in ("hp","atk","matk","def","mdef","spd","out_max","tank_raw","type_adv","skill_max_power","skill_best_priority","skill_min_cost","skill_stab_power","skill_functional_count","skill_count")})


if __name__ == "__main__":
    main()
