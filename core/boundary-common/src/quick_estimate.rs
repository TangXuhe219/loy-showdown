//! 薄预估（ADR-423 P0.5）：**不依赖引擎会话**的只读伤害估算。
//!
//! ---------------------------------------------------------------------------
//! 为什么需要
//! ---------------------------------------------------------------------------
//! 面板的伤害数字目前只有一条来源：引擎会话里的 `skills_against`。它要求「引擎已知该宠 +
//! 号位板 + 图鉴技能条目 + 视图模式=参战」，任一缺失就整格 `—`（用户 2026-11-28 反复报障
//! 「明明配方齐全却算不出」）。本模块提供第二条**薄路径**：
//!
//! 输入 = 攻/防的有效六维（含能力等级）+ 技能的威力/系别/分类/段数 + 双方属性，
//! 输出 = 同一套 `damage_core` 公式算出的伤害与 HP%；**不查图鉴、不建引擎、不看号位板**。
//!
//! 纪律（L1-018 / L1-019）：
//! - 公式只有一份——直接复用 `damage_core::calculate_damage`（禁止在本模块另写公式）；
//! - 只读展示：调用方**禁止**把结果回灌引擎/军师/合法动作；
//! - 假设必须显式：调用方传入 `assumptions`（如「敌方性格/个体按区间中点」），
//!   本模块再追加自身能判定的假设（系别未知 / 段数未知 / 未计特性与天气）；
//! - 不猜：六维非正、威力 ≤0、分类非物理/魔法 ⇒ `ok:false` + 原因。

use serde::{Deserialize, Serialize};

use damage_core::type_chart::full_type_chart;
use damage_core::{
    calculate_damage, calculate_type_modifier, BattleContext, ElementType, PetStats,
    RoundingMode, Skill, SkillCategory, TypeEffectiveness,
};

/// 一方的有效六维 + 属性（属性用于 STAB/克制；缺省 = 未知，按中性算并记假设）。
#[derive(Debug, Clone, Deserialize)]
pub struct QuickCombatant {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
    #[serde(default)]
    pub types: Vec<String>,
}

/// 能力等级（净层数；每层 10%，引擎同口径）。物攻/魔攻、物防/魔防分开。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct QuickStages {
    #[serde(default)]
    pub attack: i32,
    #[serde(default)]
    pub magic_attack: i32,
    #[serde(default)]
    pub defense: i32,
    #[serde(default)]
    pub magic_defense: i32,
}

/// 技能输入（来自协议技能池 / 图鉴 / 号位板任意一处；威力与系别是唯一硬前提）。
#[derive(Debug, Clone, Deserialize)]
pub struct QuickSkill {
    pub power: i32,
    /// `physical` / `magical`（`defense`/`status` 不是攻击技 ⇒ ok:false）。
    pub category: String,
    /// 技能系别英文名（`fire`/`water`/…）；缺省/非法 ⇒ 中性并记假设。
    #[serde(default)]
    pub element: Option<String>,
    /// 段数（连击）；缺省 1。
    #[serde(default)]
    pub hits: Option<i32>,
}

/// 估算输入。
#[derive(Debug, Clone, Deserialize)]
pub struct QuickEstimateInput {
    pub attacker: QuickCombatant,
    pub defender: QuickCombatant,
    pub skill: QuickSkill,
    /// 攻方等级（默认 60；PVP 平衡级）。
    #[serde(default)]
    pub attacker_level: Option<i32>,
    /// 观战/特性等额外最终乘区（默认 1.0；调用方无证据时不要传）。
    #[serde(default)]
    pub final_modifier: Option<f64>,
    #[serde(default)]
    pub attacker_stages: Option<QuickStages>,
    #[serde(default)]
    pub defender_stages: Option<QuickStages>,
    /// 调用方已知的假设（原样回显；本模块再追加自己的假设）。
    #[serde(default)]
    pub assumptions: Vec<String>,
}

/// 估算结果（JSON 契约；wasm/ffi 同形）。
#[derive(Debug, Clone, Serialize)]
pub struct QuickEstimateOutput {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// 单段伤害。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub damage: Option<i32>,
    /// 段数合计伤害（= damage × hits）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_damage: Option<i32>,
    /// 合计伤害占受击方最大 HP 的百分比。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_percent: Option<f64>,
    pub assumptions: Vec<String>,
}

/// 能力等级倍率（攻/防同一口径，对齐引擎 `PetBattleState::effective_stats`，公开仓 #303）：
/// 净档 ≥ 0 线性 `1 + 0.10×stage`，净档 < 0 倒数 `1/(1+|0.10×stage|)`。
/// 引擎对层数无 clamp，这里同步不设 ±10 截断。薄预估输入为合并后的单档，
/// 与引擎「同通道先合并再取倍率」同构。
fn stat_stage_mult(stage: i32) -> f64 {
    let net = 0.10 * stage as f64;
    if net < 0.0 { 1.0 / (1.0 - net) } else { 1.0 + net }
}

/// 攻击档倍率（物攻/魔攻通道）。2026-12-19 前是双向线性——攻方被降攻时 −5 档按 ×0.5 算，
/// 实为 ×1/1.5（双视角语料：攻方负档伤害行线性 0/29、倒数 15/29 精确命中；游戏公式
/// `attackModifierPercent` 负值即倒数）。与 [defense_stage_mult] 同构。
fn stage_mult(stage: i32) -> f64 {
    stat_stage_mult(stage)
}

/// 防御档倍率（物防/魔防通道，公开仓 #40 起负档走倒数）。
fn defense_stage_mult(stage: i32) -> f64 {
    stat_stage_mult(stage)
}

fn parse_types(types: &[String]) -> Vec<ElementType> {
    types
        .iter()
        .filter_map(|t| ElementType::from_name(t))
        .collect()
}

/// 执行估算（纯函数）。
pub fn estimate(input: &QuickEstimateInput) -> QuickEstimateOutput {
    let mut assumptions = input.assumptions.clone();
    let category = match input.skill.category.trim().to_ascii_lowercase().as_str() {
        "physical" => SkillCategory::Physical,
        "magical" | "magic" => SkillCategory::Magical,
        _ => {
            return QuickEstimateOutput {
                ok: false,
                reason: Some("non_damaging_skill".into()),
                damage: None,
                total_damage: None,
                hp_percent: None,
                assumptions,
            }
        }
    };
    if input.skill.power <= 0 {
        return QuickEstimateOutput {
            ok: false,
            reason: Some("zero_power".into()),
            damage: None,
            total_damage: None,
            hp_percent: None,
            assumptions,
        };
    }
    let (atk, mag, def, mdef) = (
        input.attacker.attack,
        input.attacker.magic_attack,
        input.defender.defense,
        input.defender.magic_defense,
    );
    if atk <= 0 || mag <= 0 || def <= 0 || mdef <= 0 || input.attacker.hp <= 0 || input.defender.hp <= 0 {
        return QuickEstimateOutput {
            ok: false,
            reason: Some("invalid_stats".into()),
            damage: None,
            total_damage: None,
            hp_percent: None,
            assumptions,
        };
    }

    // 能力等级：物攻/魔攻、物防/魔防各自通道（每层 ±10%；攻/防同口径——正档线性、
    // 负档走倒数倍率，引擎 effective_stats 同口径，见 stat_stage_mult）。
    // ★ 必须写进**对应通道**：魔法技读 `magic_attack`/`magic_defense`，写错通道会静默丢层数
    //   （2026-11-28 自查 bug，测试 `magical_stages_change_damage_both_directions` 锁住）。
    // DBT-ENGINE-052（2026-12-19）：游戏把能力等级倍率当作**不取整**修饰符乘进伤害公式
    // （语料 66:0）——不再把 ×倍率 后的属性 round 成整数面板，而是基数面板原样进公式、
    // 倍率之比走 `attack_defense_rank_modifier` 乘区（与引擎 `effective_damage_base` 同口径）。
    let a_st = input.attacker_stages.clone().unwrap_or_default();
    let d_st = input.defender_stages.clone().unwrap_or_default();
    let physical = matches!(category, SkillCategory::Physical);
    let rank_modifier = if physical {
        stage_mult(a_st.attack) / defense_stage_mult(d_st.defense)
    } else {
        stage_mult(a_st.magic_attack) / defense_stage_mult(d_st.magic_defense)
    };
    let attacker = PetStats::new(
        input.attacker.hp,
        atk,
        mag,
        input.attacker.defense,
        input.attacker.magic_defense,
        input.attacker.speed,
    );
    let defender = PetStats::new(
        input.defender.hp,
        input.defender.attack,
        input.defender.magic_attack,
        def,
        mdef,
        input.defender.speed,
    );

    // 系别：技能系别缺省 ⇒ 中性；双方属性缺省 ⇒ 中性（都记假设，不猜）。
    let attacker_types = parse_types(&input.attacker.types);
    let defender_types = parse_types(&input.defender.types);
    let element = input
        .skill
        .element
        .as_deref()
        .and_then(ElementType::from_name);
    let type_modifier = match element {
        Some(el) if !defender_types.is_empty() => {
            let effects: Vec<TypeEffectiveness> = defender_types
                .iter()
                .map(|d| full_type_chart().effectiveness_of(el, *d))
                .collect();
            calculate_type_modifier(&effects)
        }
        Some(_) => {
            assumptions.push("受击方属性未知⇒克制按 1.0".into());
            1.0
        }
        None => {
            assumptions.push("技能系别未知⇒克制按 1.0".into());
            1.0
        }
    };
    let same_type_modifier = match element {
        Some(el) if attacker_types.contains(&el) => 1.25,
        Some(_) => 1.0,
        None => {
            assumptions.push("技能系别未知⇒本系加成按 1.0".into());
            1.0
        }
    };

    let level = input.attacker_level.unwrap_or(60).clamp(1, 100);
    let context = BattleContext::new(
        level,
        0,
        0.0,
        0.0,
        same_type_modifier,
        type_modifier,
        rank_modifier,
        input.final_modifier.unwrap_or(1.0),
        RoundingMode::Normal,
    );
    let skill = Skill::new("quick", input.skill.power, category);
    let result = calculate_damage(&attacker, &defender, &skill, &context);
    let hits = input.skill.hits.unwrap_or(1).clamp(1, 10);
    if input.skill.hits.is_none() {
        assumptions.push("段数未知⇒按单段".into());
    }
    let total = result.damage.saturating_mul(hits);
    let hp_percent = if input.defender.hp > 0 {
        total as f64 / input.defender.hp as f64 * 100.0
    } else {
        0.0
    };
    assumptions.push("未计特性/天气/场地".into());
    QuickEstimateOutput {
        ok: true,
        reason: None,
        damage: Some(result.damage),
        total_damage: Some(total),
        hp_percent: Some(hp_percent),
        assumptions,
    }
}

/// JSON 入口（wasm/ffi 共用；坏 JSON / 缺字段 ⇒ ok:false，不 panic）。
pub fn estimate_json(json: &str) -> String {
    match serde_json::from_str::<QuickEstimateInput>(json) {
        Ok(input) => serde_json::to_string(&estimate(&input)).unwrap_or_else(|_| {
            r#"{"ok":false,"reason":"serialize_error","assumptions":[]}"#.to_string()
        }),
        Err(e) => format!(
            r#"{{"ok":false,"reason":"bad_json: {}","assumptions":[]}}"#,
            e.to_string().replace('"', "'")
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn combatant(hp: i32, atk: i32, def: i32) -> QuickCombatant {
        QuickCombatant {
            hp,
            attack: atk,
            magic_attack: atk,
            defense: def,
            magic_defense: def,
            speed: 100,
            types: vec![],
        }
    }

    fn base_input() -> QuickEstimateInput {
        QuickEstimateInput {
            attacker: QuickCombatant {
                types: vec!["fire".into()],
                ..combatant(400, 300, 200)
            },
            defender: QuickCombatant {
                types: vec!["grass".into()],
                ..combatant(350, 250, 180)
            },
            skill: QuickSkill {
                power: 100,
                category: "physical".into(),
                element: Some("fire".into()),
                hits: Some(1),
            },
            attacker_level: Some(60),
            final_modifier: None,
            attacker_stages: None,
            defender_stages: None,
            assumptions: vec![],
        }
    }

    #[test]
    fn positive_damage_and_percent() {
        let out = estimate(&base_input());
        assert!(out.ok, "{out:?}");
        assert!(out.damage.unwrap_or(0) > 0);
        assert!(out.hp_percent.unwrap_or(0.0) > 0.0);
    }

    /// 能力等级进公式：攻方 +2 物攻 与 受方 +2 物防 都必须改变伤害（用户「敌方增益要算」）。
    #[test]
    fn stages_change_damage_both_directions() {
        let base = estimate(&base_input()).damage.unwrap();
        let mut up = base_input();
        up.attacker_stages = Some(QuickStages { attack: 2, ..Default::default() });
        let atk_up = estimate(&up).damage.unwrap();
        assert!(atk_up > base, "攻方 +2 物攻应提高伤害：{base} -> {atk_up}");

        let mut down = base_input();
        down.defender_stages = Some(QuickStages { defense: 2, ..Default::default() });
        let def_up = estimate(&down).damage.unwrap();
        assert!(def_up < base, "受方 +2 物防应降低伤害：{base} -> {def_up}");
    }

    /// ★ 魔法技同样吃能力等级（物攻/魔攻、物防/魔防是分开的通道）。
    ///
    /// 2026-11-28 自查发现的真 bug：初版把「已按类别缩放的值」一律写进 `PetStats.attack`，
    /// 魔法技走的是 `magic_attack` 字段 ⇒ 魔攻/魔防层数被静默丢弃（用户「敌方增益要算」
    /// 对魔法攻方同样成立）。本测试锁住两个方向。
    #[test]
    fn magical_stages_change_damage_both_directions() {
        let mut base = base_input();
        base.skill.category = "magical".into();
        let d0 = estimate(&base).damage.unwrap();

        let mut up = base.clone();
        up.attacker_stages = Some(QuickStages { magic_attack: 2, ..Default::default() });
        let d_up = estimate(&up).damage.unwrap();
        assert!(d_up > d0, "魔攻 +2 应提高魔法伤害：{d0} -> {d_up}");

        let mut down = base.clone();
        down.defender_stages = Some(QuickStages { magic_defense: 2, ..Default::default() });
        let d_down = estimate(&down).damage.unwrap();
        assert!(d_down < d0, "魔防 +2 应降低魔法伤害：{d0} -> {d_down}");
    }

    /// 防御负档走倒数倍率（引擎 #40 口径）：−8 档的伤害必须等价于把防御面板
    /// 缩到 ×1/1.8（≈0.556），而不是线性的 ×1/5（0.20）。用「等价面板」对拍，
    /// 不依赖伤害公式形态——两条路径只差防御输入，其余全同。
    #[test]
    fn defense_negative_stage_matches_reciprocal_panel() {
        let mut staged = base_input();
        staged.defender_stages = Some(QuickStages { defense: -8, ..Default::default() });
        let d_staged = estimate(&staged).damage.unwrap();

        let mut panel = base_input();
        panel.defender.defense = (180.0 * defense_stage_mult(-8)).round() as i32; // 180 → 100
        let d_panel = estimate(&panel).damage.unwrap();

        assert_eq!(d_staged, d_panel, "物防 −8 档应等价于面板 ×(1/1.8)：{d_staged} vs {d_panel}");

        let mut mstaged = base_input();
        mstaged.skill.category = "magical".into();
        mstaged.defender_stages = Some(QuickStages { magic_defense: -8, ..Default::default() });
        let d_mstaged = estimate(&mstaged).damage.unwrap();

        let mut mpanel = mstaged.clone();
        mpanel.defender_stages = None;
        mpanel.defender.magic_defense = (180.0 * defense_stage_mult(-8)).round() as i32;
        let d_mpanel = estimate(&mpanel).damage.unwrap();

        assert_eq!(d_mstaged, d_mpanel, "魔防 −8 档应等价于面板 ×(1/1.8)：{d_mstaged} vs {d_mpanel}");
    }

    /// 攻击负档同走倒数倍率（引擎 #303 口径）：−5 档的伤害必须等价于把攻击面板
    /// 缩到 ×1/1.5（≈0.667），而不是线性的 ×0.5；≤ −10 档也不再塌成 1 点攻击。
    #[test]
    fn attack_negative_stage_matches_reciprocal_panel() {
        let base_atk = f64::from(base_input().attacker.attack);

        let mut staged = base_input();
        staged.attacker_stages = Some(QuickStages { attack: -5, ..Default::default() });
        let d_staged = estimate(&staged).damage.unwrap();

        let mut panel = base_input();
        panel.attacker.attack = (base_atk * stage_mult(-5)).round() as i32;
        let d_panel = estimate(&panel).damage.unwrap();

        assert_eq!(d_staged, d_panel, "物攻 −5 档应等价于面板 ×(1/1.5)：{d_staged} vs {d_panel}");

        let mut linear = base_input();
        linear.attacker.attack = (base_atk * 0.5).round() as i32; // 旧线性口径
        assert_ne!(d_staged, estimate(&linear).damage.unwrap(), "旧线性 ×0.5 口径不应再成立");

        // 魔攻通道同构
        let mut mstaged = base_input();
        mstaged.skill.category = "magical".into();
        mstaged.attacker_stages = Some(QuickStages { magic_attack: -5, ..Default::default() });
        let mut mpanel = mstaged.clone();
        mpanel.attacker_stages = None;
        mpanel.attacker.magic_attack = (f64::from(mpanel.attacker.magic_attack) * stage_mult(-5)).round() as i32;
        assert_eq!(estimate(&mstaged).damage.unwrap(), estimate(&mpanel).damage.unwrap(), "魔攻 −5 档同口径");

        let mut deep = base_input();
        deep.attacker_stages = Some(QuickStages { attack: -18, ..Default::default() });
        let d_deep = estimate(&deep).damage.unwrap();
        let mut deep_panel = base_input();
        deep_panel.attacker.attack = (base_atk / 2.8).round() as i32;
        assert_eq!(d_deep, estimate(&deep_panel).damage.unwrap(), "−18 档 = 面板 ×1/2.8，不塌成 1 点");
    }

    /// DBT-ENGINE-052：能力等级倍率**不取整**直接进伤害公式（游戏口径）。
    /// 攻 80 × −1 档 = 72.727…（不是取整 73），90 威力 / 80 防 / 60 级 ⇒
    /// floor(73.836) = 73；若先取整成 73 攻 ⇒ floor(74.113) = 74。
    #[test]
    fn stage_multiplier_is_not_rounded_before_damage() {
        let mut input = base_input();
        input.attacker = combatant(400, 80, 200);
        input.defender = combatant(350, 80, 80);
        input.skill.element = None;
        input.skill.power = 90;
        input.attacker_stages = Some(QuickStages { attack: -1, ..Default::default() });
        let d = estimate(&input).damage.unwrap();
        assert_eq!(d, 73, "攻击 −1 档应按 72.727 不取整算（取整口径会给 74）");
    }

    /// helper 单元口径：攻/防通道同口径——正档线性、负档倒数，层数无 ±10 截断（引擎同口径）。
    #[test]
    fn stage_mult_helpers_match_engine_channels() {
        assert!((stage_mult(-8) - 1.0 / 1.8).abs() < 1e-9);
        assert!((stage_mult(12) - 2.2).abs() < 1e-9);
        assert!((defense_stage_mult(-8) - 1.0 / 1.8).abs() < 1e-9);
        assert!((defense_stage_mult(-12) - 1.0 / 2.2).abs() < 1e-9);
        assert!((defense_stage_mult(2) - 1.2).abs() < 1e-9);
    }

    /// 段数按合计返回；变化技/零威力不硬算。
    #[test]
    fn hits_multiply_and_non_attacks_rejected() {        let mut multi = base_input();
        multi.skill.hits = Some(5);
        let single = estimate(&base_input()).total_damage.unwrap();
        assert_eq!(estimate(&multi).total_damage.unwrap(), single * 5);

        let mut status = base_input();
        status.skill.category = "status".into();
        let out = estimate(&status);
        assert!(!out.ok);
        assert_eq!(out.reason.as_deref(), Some("non_damaging_skill"));
    }

    #[test]
    fn bad_json_is_not_a_panic() {
        let out = estimate_json("{not json");
        assert!(out.contains("\"ok\":false"));
    }
}
