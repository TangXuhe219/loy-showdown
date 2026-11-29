# -*- coding: utf-8 -*-
"""
regression.py
=============
来源核对推导「爱心尾巴」6 维评分体系。

假设（透明、可验证）：
  A. 综合分 = 6 维加权和（+ 截距），权重非负更有解释意义（但不强行约束）。
  B. 客观维由种族值/克制表直接回归（线性）：
       输出   ~ a*out_max + b
       耐久   ~ a*tank_raw + b
       速度   ~ a*spd + b
       属性   ~ a*type_adv + b
  C. 主观维（技能/特性）：
       技能   ~ 技能池特征（max_power / best_priority / min_cost / functional_count / stab_power）
       特性   ~ trait 文本 rubric 打分（关键词命中计数）+ 回归残差
     主观维如实报告 R^2 与残差（"主观余量"），不伪造黑箱。

所有拟合用 numpy.linalg.lstsq（最小二乘，含截距），无外部依赖。

输出：
  regression_report.json  —— 权重/系数/误差汇总
  regression_report.md    —— 可读报告
"""
import json
import os
import re
import numpy as np

import os as _os
_OUT_THIS = _os.path.dirname(_os.path.abspath(__file__))
OUT = _os.environ.get("UP_SCORE_OUT_DIR", _OUT_THIS)
DIM = ["输出", "耐久", "速度", "特性", "属性", "技能"]


def load():
    scores = json.load(open(os.path.join(OUT, "scores.json"), encoding="utf-8"))
    feats = json.load(open(os.path.join(OUT, "features.json"), encoding="utf-8"))
    # 对齐（与 build_dataset 的别名一致）
    alias = {"圣剑-X": "圣剑-Ⅹ", "爆炎喷喷": "爆焰喷喷"}
    pets = []
    for name, sc in scores.items():
        proj = alias.get(name, name)
        if proj in feats:
            row = {"name": name}
            row.update(sc)
            row["feat"] = feats[proj]
            pets.append(row)
    return pets


def fit_1d(x, y):
    """y ~ a*x + b。返回 (a, b, r2, resid_std)。"""
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    A = np.vstack([x, np.ones_like(x)]).T
    coef, *_ = np.linalg.lstsq(A, y, rcond=None)
    pred = A @ coef
    ss_res = float(np.sum((y - pred) ** 2))
    ss_tot = float(np.sum((y - y.mean()) ** 2))
    r2 = 1 - ss_res / ss_tot if ss_tot > 1e-9 else 0.0
    resid_std = float(np.sqrt(ss_res / max(1, len(x) - 2)))
    return float(coef[0]), float(coef[1]), float(r2), resid_std


def fit_multi(X, y):
    """y ~ X @ w + b （X: n x k）。返回 (w_with_intercept, r2, resid_std)。"""
    X = np.asarray(X, float)
    y = np.asarray(y, float)
    n = len(y)
    A = np.hstack([X, np.ones((n, 1))])
    coef, *_ = np.linalg.lstsq(A, y, rcond=None)
    pred = A @ coef
    ss_res = float(np.sum((y - pred) ** 2))
    ss_tot = float(np.sum((y - y.mean()) ** 2))
    r2 = 1 - ss_res / ss_tot if ss_tot > 1e-9 else 0.0
    resid_std = float(np.sqrt(ss_res / max(1, n - (X.shape[1] + 1))))
    return coef, float(r2), resid_std


def trait_rubric_score(trait_text):
    """特性文本关键词 rubric（透明打分，分值累加）。
    类别与权重（初版，后续可用文案定性理由校准）：
      增伤/输出类 +2；续航/回复 +2；控场/强化/先手 +1.5；
      免控/解控/净化 +1.5；抗性/减伤 +1.5；反制/反弹 +1。
    返回 (score, hit_categories)。
    """
    if not trait_text:
        return 0.0, []
    t = trait_text
    rules = {
        "增伤": ["伤害", "威力", "本系增伤", "攻击提升", "攻击提高", "增伤", "伤害提升"],
        "续航": ["回复", "恢复", "吸血", "回血", "每回合回", "治疗"],
        "控场": ["强化", "速度提升", "加速", "天气", "先手", "控制", "降低敌", "能力下降"],
        "免控": ["免疫", "解除", "净化", "免控", "无视"],
        "抗性": ["减伤", "受伤降低", "伤害减免", "抵抗", "防御提升"],
        "反制": ["反弹", "反伤", "反射"],
    }
    weights = {"增伤": 2.0, "续航": 2.0, "控场": 1.5, "免控": 1.5, "抗性": 1.5, "反制": 1.0}
    score = 0.0
    hits = []
    for cat, kws in rules.items():
        if any(k in t for k in kws):
            score += weights[cat]
            hits.append(cat)
    return score, hits


def main():
    pets = load()
    print("样本数:", len(pets))
    names = [p["name"] for p in pets]
    Y = {d: np.array([p[d] for p in pets], float) for d in DIM}
    comp = np.array([p["综合"] for p in pets], float)
    F = [p["feat"] for p in pets]

    report = {"n_samples": len(pets), "objective_dims": {}, "subjective_dims": {},
              "composite": {}, "notes": []}

    # ---- A. 综合分 = 6 维加权 ----
    X_comp = np.column_stack([Y[d] for d in DIM])  # n x 6
    w_comp, r2_comp, resid_comp = fit_multi(X_comp, comp)
    report["composite"] = {
        "weights": {d: round(float(w_comp[i]), 4) for i, d in enumerate(DIM)},
        "intercept": round(float(w_comp[-1]), 4),
        "r2": round(r2_comp, 4),
        "resid_std": round(resid_comp, 4),
    }
    norm = float(np.sum([max(0, w_comp[i]) for i in range(6)]))
    if norm > 0:
        report["composite"]["weights_normalized"] = {
            d: round(float(max(0, w_comp[i])) / norm, 4) for i, d in enumerate(DIM)}

    # ---- B. 客观维回归 ----
    obj_defs = {
        "输出": ("out_max", "max(攻击,魔攻)"),
        "耐久": ("tank_raw", "hp+防御+魔防"),
        "速度": ("spd", "速度"),
        "属性": ("type_adv", "抗性数-弱点数"),
    }
    for dim, (feat_key, desc) in obj_defs.items():
        x = [f[feat_key] for f in F]
        a, b, r2, rs = fit_1d(x, Y[dim])
        report["objective_dims"][dim] = {
            "feature": feat_key, "feature_desc": desc,
            "coef": round(a, 4), "intercept": round(b, 4),
            "r2": round(r2, 4), "resid_std": round(rs, 4),
        }

    # ---- C. 主观维：技能 ----
    skill_feats = ["skill_max_power", "skill_best_priority", "skill_min_cost",
                   "skill_stab_power", "skill_functional_count", "skill_count"]
    X_skill = np.column_stack([[f[k] for f in F] for k in skill_feats])
    w_skill, r2_skill, rs_skill = fit_multi(X_skill, Y["技能"])
    report["subjective_dims"]["技能"] = {
        "features": skill_feats,
        "coef": {skill_feats[i]: round(float(w_skill[i]), 4) for i in range(len(skill_feats))},
        "intercept": round(float(w_skill[-1]), 4),
        "r2": round(r2_skill, 4), "resid_std": round(rs_skill, 4),
    }

    # ---- C2. 主观维：特性（rubric + 回归） ----
    rubric = [trait_rubric_score(f["trait_text"]) for f in F]
    rubric_score = [r[0] for r in rubric]
    a, b, r2, rs = fit_1d(rubric_score, Y["特性"])
    report["subjective_dims"]["特性"] = {
        "rubric_def": "见 trait_rubric_score：增伤/续航+2, 控场/免控/抗性+1.5, 反制+1",
        "rubric_coef": round(a, 4), "rubric_intercept": round(b, 4),
        "r2": round(r2, 4), "resid_std": round(rs, 4),
        "category_hits": {names[i]: rubric[i][1] for i in range(len(names))},
    }

    json.dump(report, open(os.path.join(OUT, "regression_report.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)

    # ---- 可读报告 ----
    lines = []
    lines.append("# 爱心尾巴 6 维评分体系 · 来源核对回归报告\n")
    lines.append("样本数: %d 只（文案∩项目数据）\n" % len(pets))
    lines.append("\n## 1. 综合分 = 6 维加权和\n")
    lines.append("公式: 综合 ≈ " + " + ".join(
        "%s·%s" % (report["composite"]["weights"][d], d) for d in DIM)
        + " + %.3f" % report["composite"]["intercept"])
    lines.append("R² = %.3f, 残差σ = %.2f\n" % (r2_comp, resid_comp))
    if "weights_normalized" in report["composite"]:
        lines.append("归一化权重（仅正项，Σ=1）: " + ", ".join(
            "%s=%.2f" % (d, report["composite"]["weights_normalized"][d]) for d in DIM))
    lines.append("\n## 2. 客观维回归（种族值/克制表 → 评分）\n")
    for dim in ("输出", "耐久", "速度", "属性"):
        o = report["objective_dims"][  dim]
        lines.append("- **%s** = %.4f·%s + %.2f | R²=%.3f σ=%.2f"
                     % (dim, o["coef"], o["feature"], o["intercept"], o["r2"], o["resid_std"]))
    lines.append("\n## 3. 主观维\n")
    sk = report["subjective_dims"]["技能"]
    lines.append("- **技能**: 多变量回归（%d 特征）→ R²=%.3f σ=%.2f"
                 % (len(skill_feats), sk["r2"], sk["resid_std"]))
    lines.append("  系数: " + ", ".join("%s=%s" % (k, v) for k, v in sk["coef"].items()))
    tr = report["subjective_dims"]["特性"]
    lines.append("- **特性**: rubric 打分（关键词命中）回归 → R²=%.3f σ=%.2f"
                 % (tr["r2"], tr["resid_std"]))
    lines.append("  rubric 系数 a=%.3f, 截距=%.2f" % (tr["rubric_coef"], tr["rubric_intercept"]))
    lines.append("\n## 4. 解读与风险\n")
    lines.append("- 客观维（输出/耐久/速度/属性）若 R² 高（>0.8），说明 UP 主要按种族值线性给分。")
    lines.append("- 主观维（技能/特性）R² 通常偏低，残差即「主观余量」，应在落地时如实标注，不伪装确定性。")
    lines.append("- 综合分权重反映 UP 对各维度的看重程度（纯客观，零假设）。")
    open(os.path.join(OUT, "regression_report.md"), "w", encoding="utf-8").write("\n".join(lines))

    # ---- 控制台摘要 ----
    print("=== 综合分权重 ===")
    for d in DIM:
        print("  %s: %.3f" % (d, report["composite"]["weights"][d]))
    print("  截距 %.3f  R²=%.3f σ=%.2f" % (report["composite"]["intercept"], r2_comp, resid_comp))
    print("\n=== 客观维 ===")
    for dim in ("输出", "耐久", "速度", "属性"):
        o = report["objective_dims"][dim]
        print("  %s: a=%.3f b=%.2f R²=%.3f" % (dim, o["coef"], o["intercept"], o["r2"]))
    print("\n=== 主观维 ===")
    print("  技能 R²=%.3f σ=%.2f" % (sk["r2"], sk["resid_std"]))
    print("  特性 rubric R²=%.3f σ=%.2f" % (tr["r2"], tr["resid_std"]))
    print("\n报告已输出: regression_report.json / regression_report.md")


if __name__ == "__main__":
    main()
