//! 奇遇壳子面板公式（v2 · 2026-11-07 来源核对同行工具后重构）。
//!
//! ## 来源
//!
//! 同行群友工具「性格推算器.exe」（.NET / `RocoInverse` 命名空间）静态反编译 +
//! IL 常量审计结果（未运行该二进制）。关键方法：
//! `RocoInverse.Calc.NormalAbility` / `Calc.EncounterAbility` / `DamageEngine.Compute`
//! / `HpEngine.Compute`。IL 层核对到的双精度常量：`2.004`、`0.989`、`1.285`、`1000.0`
//! （K 系数）、`0.45`/`10.0`/`41.0`（伤害等级系数）、`44`/`1.5`（生命），无隐藏常量。
//!
//! ## 结论
//!
//! **壳子 = 本体种族，但没有成长、没有个体**；性格只有 ±10% 三档（不是普通精灵的
//! 「10% + 2%/星级」）。基式与普通精灵属性链同构：
//!
//! ```text
//! 壳子面板 = Round( ((等级/100 + 0.5) * 种族 * (1 + 性格) + 10) * K )
//! ```
//!
//! 其中 `K` **逐精灵不同**（不是常数），同行口径：
//!
//! ```text
//! K = Round3( 2.004 + 0.989 * 终态种族/本体种族 - 1.285 * 本体六维和/1000 )
//! ```
//!
//! 深蓝鲸 2.199 / 伊雷龙 2.567 / 蟹蟹椰 2.578 / 果冻 2.431。
//! 故「一个常数乘 0 星面板」的口径**已被证伪**（旧实现 `WILD_PANEL_COEFF` 已删除）。
//!
//! ## 本模块的取舍（两条线不对称，均带实测依据）
//!
//! - **攻击线 = 同行 K 模型**（种族相关）。本批 10 行实测反解 **244~307**，K 模型给
//!   **248~291**，落在实测带内 → 采用其**形状与量级**。
//!   **但绝对标定未定**：把同行 `DamageEngine.Compute` 整条算法移植后跑我方数据
//!   （`tools/qiyu/verify_peer_engine.py`），反解出的「我方数据要求的 K」在 **1.81~2.32**
//!   之间浮动，浮动幅度全部来自靶子（我方精灵）未记录的防御个体 ⇒ 与同行 K 的偏差
//!   （3.5%~21%）同量级、无法分离。**禁止表述为「K=2.199 已验证」**（ADR-310 §3.3/§5.4）。
//! - **防御线 = 种族无关的等级曲线**（`SHELL_DEF_RACE_FIT`）。本批 11 个反解点中，
//!   除伊雷龙单点外全部落在 ±2%：深蓝鲸 L42 中性 190、+10% 208、L36 179、L35 177。
//!   这**不是**同行 K 模型（K 会给 307，偏高 62%），故防御线单独拟合。
//!
//! ## 反解前置结算清单（2026-11-06 教训：漏项会被乘法链放大成假结论）
//!
//! 由「实测伤害」反解壳子面板前，**必须逐项确认**下列因子，任一漏掉都会把偏差算进壳子：
//!
//! 攻击侧（影响「我方伤害 → 敌方防御」）
//! 1. 我方面板：种族 + 星级倍率 + 成长 + 性格（+ 天赋/资质道具，若有）；
//! 2. 我方效果骰子：基础 +10%（物攻/魔攻）、强攻 +25%、物理/魔法强化 +100%、全能 +30%；
//! 3. 技能威力修正：巧劲 +20 / 强力巧劲 +40（加在威力上，**不是**乘区）；
//!    （2026-11-07 由同行数据交叉确认：第 5 行 vs 第 3 行比值 1.381，只有「加 +40」成立，
//!    纯乘区口径预测 1.042，实测排除）
//! 4. 连击/连动：连打 +1 / 强力连打 +3 / 连动额外释放一次 → 记录的是总量还是单段；
//! 5. **特性层数**（迪莫「最好的伙伴」）：按先手顺序，第 1 回合 0 层、命中克制后 +1，
//!    后续回合按层数 ×(1+20%×N)；**记录的是哪一回合的伤害决定了用几层**；
//! 6. 觉醒：本系强化 0.25+0.15N；极化/钝化 = 独立比值乘区
//!    `基数 × clamp((1+攻方45%×N)/(1+受方45%×M), 0.6, 1.8)`（2026-11-07 官方表定案）。
//!    漏算方向（伤害 ∝ 1/防御 ⇒ 反解防御 = D_真 ÷ ratio）：**攻方极化漏算 → 反解防御虚低**
//!    （观察伤害被极化放大）；**受方钝化漏算 → 反解防御虚高**（观察伤害被钝化压低，
//!    M=5 时虚高至 ×1.67）。两者方向相反，可互为校验；
//!    现有奇遇样本（迪莫4星觉醒0 × 野怪壳子）双方觉醒恒 0 ⇒ ratio ≡ 1，既有拟合不受影响。
//! 7. 克制/抵抗：图鉴 ×2/×0.5，但被「克制 250%/350%、抵抗 40%/25%」等骰子**替换**；
//! 8. 精准打击：伤害 ×2（记录值需 ÷2 还原）。
//!
//! 防御侧（影响「敌方伤害 → 我方防御」）同理，另需注意敌方性格修正与敌方增伤效果。
//!
//! ## 已登记的近似与离群（L1-019，勿当精确值宣传）
//!
//! 1. **防御线种族无关**（`SHELL_DEF_RACE_FIT = 196`）是从 10 个深蓝鲸点拟合的，
//!    仅有伊雷龙 1 个跨种族点，且该点偏高 18%（实测反解 229 vs 模型 188）。
//!    收敛路径：补「同等级、同技能、两种防御差异大的野怪」各一局 → 若跨种族仍无差异，
//!    则本条可升格为定论；若确有差异，改为按种族 + K 口径。
//! 2. **伊雷龙行（第 6 行）攻防两侧都偏高**：防御 229（模型 188，+22%）、
//!    攻击 271~316（K 模型 381，-20%~-29%）。该行是全批唯一非深蓝鲸样本，
//!    且带 `强力巧劲` + 电打龙双抵抗（威力 65，floor 噪声最大）。已登记 DBT-ENGINE-026。
//! 3. 壳子性格档位取 ±10%：由第 1/9 行（生命↑）实测反推证实——按 +20% 算会偏高 6.6%/6.9%，
//!    按 +10% 算落在 1.4%/1.4%。样本充足，可视为定论。

use crate::damage_core::StatType;

/// 壳子性格档位：提升恒 +10%、降低恒 −10%（无成长加成）。
///
/// 普通精灵是「10% + 2%/星级（封顶 20%）」，壳子没有成长，故恒 ±10%。
/// 同行工具对奇遇精灵只枚举 `{-0.1, 0.0, 0.1}`，本批实测（生命↑两行）亦证实。
pub const SHELL_NATURE_UP: f64 = 0.10;
/// 壳子性格降低档位（恒 −10%）。
pub const SHELL_NATURE_DOWN: f64 = -0.10;

/// 防御侧拟合种族值（`shell_ability` 基式里的 `race` 项）。
///
/// 由深蓝鲸 L35/36/41/42 四点反解值（177/179/188/190）拟合：
/// `Round(((L/100+0.5)*196 + 10) * (1+性格))`。属**拟合值**，见模块头「已登记的近似」。
pub const SHELL_DEF_RACE_FIT: f64 = 196.0;

/// 同行 K：壳子面板相对「本体种族基式」的倍率（逐精灵，非常数）。
///
/// `2.004 + 0.989 * 终态种族 / 本体种族 - 1.285 * 本体六维和 / 1000`，
/// 系数由 IL 常量逐位核对（`DamageEngine.Compute`）。
pub fn shell_k(final_stat: i32, base_stat: i32, base_stat_sum: i32) -> f64 {
    if base_stat <= 0 {
        return 0.0;
    }
    let raw = 2.004 + 0.989 * f64::from(final_stat) / f64::from(base_stat)
        - 1.285 * f64::from(base_stat_sum) / 1000.0;
    // 同行 Round3：三位小数后参与计算
    (raw * 1000.0).round() / 1000.0
}

/// 壳子单维基式：`Round(((等级/100 + 0.5) * 种族 * (1 + 性格) + 10) * K)`。
///
/// `nature_pct` 取 [`SHELL_NATURE_UP`] / [`SHELL_NATURE_DOWN`] / `0.0`。
pub fn shell_ability(level: i32, race: i32, nature_pct: f64, k: f64) -> i32 {
    let value = ((f64::from(level) / 100.0 + 0.5) * f64::from(race) * (1.0 + nature_pct) + 10.0) * k;
    value.round() as i32
}

/// 壳子攻击侧（物攻/魔攻同式，种族取本体对应维）。
///
/// `final_stat` = 该维在**终态形态**的种族值（无进化则等于本体）；`base_stat_sum` 为本体六维和。
pub fn shell_attack(
    level: i32,
    attack_race: i32,
    nature_pct: f64,
    final_attack_race: i32,
    base_stat_sum: i32,
) -> i32 {
    let k = shell_k(final_attack_race, attack_race, base_stat_sum);
    shell_ability(level, attack_race, nature_pct, k)
}

/// 壳子防御侧（物防/魔防同式，**种族无关**）。
///
/// 见模块头「已登记的近似」第 1 条：本式只吃等级与性格。
pub fn shell_defense(level: i32, nature_pct: f64) -> i32 {
    shell_ability(level, SHELL_DEF_RACE_FIT.round() as i32, nature_pct, 1.0)
}

/// 按维取壳子面板值。
///
/// 攻击维需调用方给终态种族与本体六维和（K 逐精灵）；防御维忽略这些入参。
pub fn shell_stat_of(
    stat: StatType,
    level: i32,
    base_race: i32,
    final_race: i32,
    base_stat_sum: i32,
    nature_pct: f64,
) -> i32 {
    match stat {
        StatType::Defense | StatType::MagicDefense => shell_defense(level, nature_pct),
        _ => shell_attack(level, base_race, nature_pct, final_race, base_stat_sum),
    }
}

/// 壳子形态（决定生命公式）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellForm {
    /// 常规奇遇：`2 * Round(B * (1+性格)) + 44`。
    Normal,
    /// 异色：常规值再 ×1.5。
    Shiny,
    /// 破盒：`Round(B * (1+性格))`，**没有 ×2 与 +44**（2026-11-07 来源核对新发现）。
    Broken,
}

impl ShellForm {
    /// 从界面/导出里的中文形态名解析；未识别返回 `None`（禁止兜底成常规）。
    pub fn parse(name: &str) -> Option<Self> {
        match name.trim() {
            "常规" | "普通" => Some(Self::Normal),
            "异色" => Some(Self::Shiny),
            "破盒" => Some(Self::Broken),
            _ => None,
        }
    }

    /// 参与生命倍率的形态名（写进观测导出用）。
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Normal => "常规",
            Self::Shiny => "异色",
            Self::Broken => "破盒",
        }
    }
}

/// 观测里的「壳子类型」（界面下拉）→ 生命公式形态。
///
/// 下拉取值是 `常规 / 污染 / 奇异 / 异色`（见 `奇遇数据收集.xlsx` 工作表2）。
/// 实测：**污染与常规的防御/生命无差异**（第 9 行常规 L35 与第 10 行污染 L35 反解同为
/// 177.4；生命反推亦同），奇异无样本 ⇒ 只有「异色」确认改生命，其余按常规处理并登记。
pub fn hp_form_of_kind(kind: &str) -> ShellForm {
    match kind.trim() {
        "异色" => ShellForm::Shiny,
        "破盒" => ShellForm::Broken,
        _ => ShellForm::Normal,
    }
}

/// 生命基底 `B = Round((等级/50 + 0.5) * 生命种族 + 等级 + 10)`（注意是 L/50，不是 L/100）。
pub fn shell_hp_base(base_hp_race: i32, level: i32) -> i32 {
    let b = (f64::from(level) / 50.0 + 0.5) * f64::from(base_hp_race) + f64::from(level) + 10.0;
    b.round() as i32
}

/// 壳子最大生命（按形态）。
pub fn shell_hp_of_form(form: ShellForm, base_hp_race: i32, level: i32, nature_coeff: f64) -> i32 {
    let base = shell_hp_base(base_hp_race, level);
    let mid = (f64::from(base) * nature_coeff).round() as i32;
    match form {
        ShellForm::Broken => mid,
        ShellForm::Normal => 2 * mid + 44,
        ShellForm::Shiny => ((2 * mid + 44) as f64 * 1.5).round() as i32,
    }
}

/// 壳子最大生命（常规奇遇）。
pub fn shell_hp(base_hp_race: i32, level: i32, nature_coeff: f64) -> i32 {
    shell_hp_of_form(ShellForm::Normal, base_hp_race, level, nature_coeff)
}

/// 异色壳子生命（常规值 ×1.5）。
pub fn shell_hp_shiny(base_hp_race: i32, level: i32, nature_coeff: f64) -> i32 {
    shell_hp_of_form(ShellForm::Shiny, base_hp_race, level, nature_coeff)
}

/// 破盒壳子生命（无 ×2 / +44）。
pub fn shell_hp_broken(base_hp_race: i32, level: i32, nature_coeff: f64) -> i32 {
    shell_hp_of_form(ShellForm::Broken, base_hp_race, level, nature_coeff)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 深蓝鲸本体六维和 = 137+44+121+125+141+50
    const WHALE_SUM: i32 = 618;
    /// 伊雷龙本体六维和 = 90+73+152+55+79+72
    const DRAGON_SUM: i32 = 521;

    #[test]
    fn k_matches_peer_coefficients() {
        // 同行实现同值：深蓝鲸无进化 ⇒ 比值 1，K = 2.004 + 0.989 - 1.285*0.618
        assert!((shell_k(121, 121, WHALE_SUM) - 2.199).abs() < 1e-9);
        // 伊雷龙 → 伊兰亚龙（魔防 79 → 99）
        assert!((shell_k(99, 79, DRAGON_SUM) - 2.574).abs() < 1e-9);
    }

    #[test]
    fn defense_matches_calibration_points() {
        // tools/qiyu/calibrate.py 反解值（观测 → 模型），深蓝鲸四点全在 ±2%
        let cases = [
            (42, SHELL_NATURE_UP * 0.0, 190.0),   // 第 1/4/5 行：反解 189.9
            (42, SHELL_NATURE_UP, 207.4),         // 第 2 行（魔防↑）：反解 207.4
            (41, SHELL_NATURE_UP, 205.8),         // 第 3/7 行（魔防↑）：反解 205.8
            (36, 0.0, 178.5),                     // 第 8 行：反解 178.5
            (35, 0.0, 177.4),                     // 第 9/10 行：反解 177.4
        ];
        for (level, nature, observed) in cases {
            let model = f64::from(shell_defense(level, nature));
            assert!(
                (model - observed).abs() / observed <= 0.02,
                "L{level} nature={nature}: 模型 {model} vs 实测 {observed}"
            );
        }
    }

    #[test]
    fn attack_k_model_lands_in_measured_band() {
        // 深蓝鲸 L42/L35 攻击反解带 244~307（我方防御个体未记录 → 区间）；
        // K 模型落在带内即合格（不追求单点命中）。
        for level in [35, 42] {
            let model = f64::from(shell_attack(level, 121, 0.0, 121, WHALE_SUM));
            assert!((244.0..=307.0).contains(&model), "L{level}: 模型 {model}");
        }
    }

    #[test]
    fn attack_scales_with_species_race() {
        // 攻击线是种族相关的：魔攻 152 的伊雷龙必须高于魔攻 121 的深蓝鲸
        let whale = shell_attack(41, 121, 0.0, 121, WHALE_SUM);
        let dragon = shell_attack(41, 152, 0.0, 190, DRAGON_SUM);
        assert!(dragon > whale, "dragon {dragon} vs whale {whale}");
    }

    #[test]
    fn nature_is_ten_percent_not_growth_scaled() {
        let neutral = shell_defense(42, 0.0);
        let up = shell_defense(42, SHELL_NATURE_UP);
        let down = shell_defense(42, SHELL_NATURE_DOWN);
        // +10%（不是 +20%）：190 → 208；−10% 为 172
        assert_eq!(neutral, 190);
        assert_eq!(up, 208);
        assert_eq!(down, 172);
        assert!(up > neutral && neutral > down);
    }

    #[test]
    fn hp_matches_measured_totals() {
        // 观测反推（累计伤害 + 剩余%）vs 模型，10 行全部 ≤2.1%
        let cases = [
            (ShellForm::Normal, 137, 42, 1.10, 572.3), // 第 1 行（生命↑）
            (ShellForm::Normal, 137, 42, 1.00, 519.2), // 第 2 行
            (ShellForm::Normal, 137, 41, 1.00, 509.8), // 第 3/7 行
            (ShellForm::Normal, 90, 41, 1.00, 384.6),  // 第 6 行（伊雷龙 污染）
            (ShellForm::Normal, 137, 36, 1.00, 477.5), // 第 8 行
            (ShellForm::Normal, 137, 35, 1.10, 510.9), // 第 9 行（生命↑）
            (ShellForm::Normal, 137, 35, 1.00, 471.8), // 第 10 行
        ];
        for (form, race, level, coeff, observed) in cases {
            let model = f64::from(shell_hp_of_form(form, race, level, coeff));
            assert!(
                (model - observed).abs() / observed <= 0.021,
                "{form:?} race={race} L{level} coeff={coeff}: 模型 {model} vs 实测 {observed}"
            );
        }
    }

    #[test]
    fn broken_form_has_no_double_or_flat_bonus() {
        // 破盒 = Round(B*(1+性格))，B(137, 42) = 236
        assert_eq!(shell_hp_base(137, 42), 236);
        assert_eq!(shell_hp_broken(137, 42, 1.0), 236);
        assert_eq!(shell_hp(137, 42, 1.0), 516);
        assert_eq!(shell_hp_shiny(137, 42, 1.0), 774);
    }

    #[test]
    fn shell_form_parse_rejects_unknown() {
        assert_eq!(ShellForm::parse("常规"), Some(ShellForm::Normal));
        assert_eq!(ShellForm::parse("破盒"), Some(ShellForm::Broken));
        assert_eq!(ShellForm::parse("污染"), None);
        assert_eq!(ShellForm::parse(""), None);
    }

    #[test]
    fn kind_maps_only_shiny_to_shiny() {
        // 污染/奇异 无实测生命差异 ⇒ 按常规；只有异色改公式
        assert_eq!(hp_form_of_kind("常规"), ShellForm::Normal);
        assert_eq!(hp_form_of_kind("污染"), ShellForm::Normal);
        assert_eq!(hp_form_of_kind("奇异"), ShellForm::Normal);
        assert_eq!(hp_form_of_kind("异色"), ShellForm::Shiny);
        assert_eq!(hp_form_of_kind("破盒"), ShellForm::Broken);
    }
}
