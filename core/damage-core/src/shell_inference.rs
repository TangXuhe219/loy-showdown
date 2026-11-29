//! 奇遇壳子性格推算（与普通野怪 [`crate::pve_nature_inference`] 并列的独立入口）。
//!
//! ## 为什么不复用 `infer_wild_nature`
//!
//! 普通野怪路径把野怪建模成 [`Cultivation::wild`](crate::cultivation::Cultivation::wild)
//! （0 星无成长）并**枚举六维个体**。壳子结构不同（ADR-310）：
//! - **没有个体**（游戏侧不存在个体条）⇒ 个体枚举失去意义；
//! - **没有成长**，性格恒 ±10%（不随星级升到 20%）；
//! - 面板基式是 `Round(((等级/100+0.5)*种族*(1+性格)+10)*K)`，不是属性链；
//! - 生命由形态决定（常规 / 异色 / 破盒），不吃 `wild_hp_multiplier`。
//!
//! 故新增独立入口，未知量从「六维个体 + 性格」缩到**只剩性格** ⇒ 判定退化成
//! 「三档性格枚举 + 正向复算」，不需要反解原语。
//!
//! ## 三条硬规则（ADR-311）
//!
//! 1. **不产出预测伤害给上层**：[`ShellInferenceOutput`] 里有预测值（单测与诊断用），
//!    但 `boundary_common::ShellInferenceOutputDto` **不包含**它——前端物理上无法
//!    把引擎预测的伤害显示出来，用户也就不会把预测值抄进「实测伤害」输入框。
//!    （若前端能显示预测值，收到的「实测」就会变成模型回声，标定数据被污染。）
//! 2. **速度维显式不支持**：壳子速度无任何实测样本，禁止用攻击式顶替。产出
//!    `unsupported` 条目，不得静默当作「该维无约束」。
//! 3. **矛盾必须自解释**：观测超出可达范围时给区间与原因，禁止兜底猜测。

use crate::damage_core::{
    calculate_damage, NatureModifier, PetBaseStats, PetStats, Skill, SkillCategory, StatType,
};
use crate::pve_nature_inference::{PveObservation, DAMAGE_ROUNDING_TOLERANCE};
use crate::shell_panel::{
    hp_form_of_kind, shell_attack, shell_defense, shell_hp_of_form, ShellForm, SHELL_NATURE_DOWN,
    SHELL_NATURE_UP,
};
use crate::stat_reverse::all_natures;

/// 壳子速度维的占位值。
///
/// 壳子速度**未建模**（无实测样本），但 [`calculate_damage`] 的 `validate_pet_stats`
/// 要求六维均 > 0。此处填常量仅为满足校验，**任何消费方禁止读取壳子速度**；
/// 速度观测走 [`ShellInferenceOutput::unsupported`] 显式拒绝，不做推断。
const SHELL_SPEED_UNMODELED: i32 = 1;

/// 壳子推算输入。
#[derive(Debug, Clone, PartialEq)]
pub struct ShellInferenceInput {
    /// 野怪**本体**六维（K 公式的 `base_stat` 与 `base_stat_sum` 用）。
    pub wild_base: PetBaseStats,
    /// 野怪**终态**六维（K 公式的 `final_stat` 用；无进化则与 `wild_base` 相同）。
    pub final_base: PetBaseStats,
    /// 野怪等级。
    pub wild_level: i32,
    /// 壳子形态（决定生命公式；`污染`/`奇异` 与常规同公式）。
    pub form: ShellForm,
    /// 观测（与普通野怪路径共用变体）。
    pub observations: Vec<PveObservation>,
}

/// 单档性格的判定结果。
#[derive(Debug, Clone, PartialEq)]
pub struct ShellNatureVerdict {
    /// 性格（`None/None` = 中性兜底档，游戏内不存在，由 UI 标注）。
    pub nature: NatureModifier,
    /// 是否存活于全部被约束的观测。
    pub compatible: bool,
    /// 排除它的观测下标（多条时取第一条）。
    pub excluded_by: Option<usize>,
}

/// 单条观测的拟合情况（**仅供 Core 单测与诊断**，不进 DTO）。
#[derive(Debug, Clone, PartialEq)]
pub struct ShellObservationFit {
    /// 观测下标（与输入同序）。
    pub observation_index: usize,
    /// 观测到的伤害 / 生命值（速度观测无此值，记 0）。
    pub observed: i32,
    /// 与 [`ShellInferenceOutput::verdicts`] 同序的预测值。
    pub predicted: Vec<i32>,
}

/// 壳子推算输出。
#[derive(Debug, Clone, PartialEq)]
pub struct ShellInferenceOutput {
    /// 31 档性格（中性 + 6×5 有序对）。
    pub verdicts: Vec<ShellNatureVerdict>,
    /// 逐条观测的矛盾自解释（无矛盾为空）。
    pub observation_diagnostics: Vec<String>,
    /// 未被任何观测约束的维度（建议补充观测方向）。
    pub unconstrained_stats: Vec<StatType>,
    /// 显式不支持项（当前恒含速度维）。
    pub unsupported: Vec<String>,
    /// 输入非法原因（非空时 `verdicts` 为空，禁止当作「全部性格被排除」）。
    pub input_error: Option<String>,
    /// 逐观测拟合（Core 内部用，**不进 DTO**）。
    pub fits: Vec<ShellObservationFit>,
}

/// 壳子性格档位：提升 +10% / 降低 −10% / 中性 0（不随星级变化）。
fn shell_nature_pct(nature: &NatureModifier, stat: StatType) -> f64 {
    if nature.increased_stat == Some(stat) {
        SHELL_NATURE_UP
    } else if nature.decreased_stat == Some(stat) {
        SHELL_NATURE_DOWN
    } else {
        0.0
    }
}

/// 按给定性格组装壳子六维面板。
fn shell_stats(input: &ShellInferenceInput, nature: &NatureModifier) -> PetStats {
    let base = &input.wild_base;
    let level = input.wild_level;
    let sum = base.hp + base.attack + base.magic_attack + base.defense + base.magic_defense + base.speed;
    PetStats::new(
        shell_hp_of_form(
            input.form,
            base.hp,
            level,
            1.0 + shell_nature_pct(nature, StatType::Hp),
        ),
        shell_attack(
            level,
            base.attack,
            shell_nature_pct(nature, StatType::Attack),
            input.final_base.attack,
            sum,
        ),
        shell_attack(
            level,
            base.magic_attack,
            shell_nature_pct(nature, StatType::MagicAttack),
            input.final_base.magic_attack,
            sum,
        ),
        shell_defense(level, shell_nature_pct(nature, StatType::Defense)),
        shell_defense(level, shell_nature_pct(nature, StatType::MagicDefense)),
        SHELL_SPEED_UNMODELED,
    )
}

/// 我方探针：只填参与计算的那一维，其余哑元 1（伤害公式各维独立）。
fn probe(stat: StatType, value: i32) -> PetStats {
    let mut s = PetStats::new(1, 1, 1, 1, 1, 1);
    match stat {
        StatType::Hp => s.hp = value,
        StatType::Attack => s.attack = value,
        StatType::MagicAttack => s.magic_attack = value,
        StatType::Defense => s.defense = value,
        StatType::MagicDefense => s.magic_defense = value,
        StatType::Speed => s.speed = value,
    }
    s
}

fn attack_stat_of(category: SkillCategory) -> StatType {
    match category {
        SkillCategory::Physical => StatType::Attack,
        SkillCategory::Magical => StatType::MagicAttack,
    }
}

fn defense_stat_of(category: SkillCategory) -> StatType {
    match category {
        SkillCategory::Physical => StatType::Defense,
        SkillCategory::Magical => StatType::MagicDefense,
    }
}

/// 校验输入：壳子面板基式对本体/终态种族做除法，任一族为 0 都会把面板打成 0。
fn validate(input: &ShellInferenceInput) -> Option<String> {
    let b = &input.wild_base;
    if b.hp <= 0 || b.attack <= 0 || b.magic_attack <= 0 || b.defense <= 0 || b.magic_defense <= 0 {
        return Some("野怪本体种族值必须全部大于 0（壳子面板以种族为分母）".to_string());
    }
    if input.final_base.attack <= 0 || input.final_base.magic_attack <= 0 {
        return Some("野怪终态物攻/魔攻种族值必须大于 0（攻击线 K 以之为分子）".to_string());
    }
    if input.wild_level < 1 || input.wild_level > 100 {
        return Some(format!("野怪等级应在 1~100，实际 {}", input.wild_level));
    }
    None
}

/// 单条观测在给定性格下的预测值；`None` = 该观测不参与约束（速度维 / 无信息）。
fn predict(
    input: &ShellInferenceInput,
    shells: &PetStats,
    obs: &PveObservation,
    cumulative_damage_totals: &mut i32,
) -> Option<i32> {
    match obs {
        PveObservation::OurSkillDamage {
            our_level,
            our_offensive_stat,
            skill,
            ..
        } => {
            let attacker = probe(attack_stat_of(skill.category), *our_offensive_stat);
            let skill_core = Skill::new(&skill.name, skill.power, skill.category);
            let context = crate::pve_nature_inference::skill_context(*our_level, skill);
            Some(calculate_damage(&attacker, shells, &skill_core, &context).damage)
        }
        PveObservation::WildSkillDamage {
            our_defensive_stat,
            skill,
            ..
        } => {
            let defender = probe(defense_stat_of(skill.category), *our_defensive_stat);
            let skill_core = Skill::new(&skill.name, skill.power, skill.category);
            let context = crate::pve_nature_inference::skill_context(input.wild_level, skill);
            Some(calculate_damage(shells, &defender, &skill_core, &context).damage)
        }
        PveObservation::WildHpTotal { .. } => Some(shells.hp),
        PveObservation::WildHpPercent { .. } => {
            // 生命周期观测的预测值用「当时累计伤害」占位（见 caller 的区间判定）
            let _ = cumulative_damage_totals;
            Some(shells.hp)
        }
        PveObservation::SpeedOrdering { .. } => None,
    }
}

/// 观测是否被预测值复现（±1 取整容差）。
fn observation_matches(obs: &PveObservation, predicted: i32) -> bool {
    let tol = DAMAGE_ROUNDING_TOLERANCE;
    match obs {
        PveObservation::OurSkillDamage {
            observed_damage, ..
        }
        | PveObservation::WildSkillDamage {
            observed_damage, ..
        } => (predicted - observed_damage).abs() <= tol,
        PveObservation::WildHpTotal { observed_hp } => (predicted - observed_hp).abs() <= tol,
        // 百分比观测：候选总生命 T 须使 (T - 累计)/T 落在显示容差带内
        PveObservation::WildHpPercent {
            our_damage_cumulative,
            remaining_percent,
        } => {
            if predicted <= 0 || *our_damage_cumulative <= 0 || !(1..=99).contains(remaining_percent) {
                return false;
            }
            let ratio = (f64::from(predicted - our_damage_cumulative) / f64::from(predicted)) * 100.0;
            (ratio - f64::from(*remaining_percent)).abs() <= 1.0
        }
        PveObservation::SpeedOrdering { .. } => false,
    }
}

/// 观测的可达区间（矛盾自解释用）。
fn reachable_range(input: &ShellInferenceInput, stat: StatType) -> (i32, i32) {
    let mut lo = i32::MAX;
    let mut hi = i32::MIN;
    for nature in all_natures() {
        let shells = shell_stats(input, &nature);
        let v = match stat {
            StatType::Hp => shells.hp,
            StatType::Attack => shells.attack,
            StatType::MagicAttack => shells.magic_attack,
            StatType::Defense => shells.defense,
            StatType::MagicDefense => shells.magic_defense,
            StatType::Speed => continue,
        };
        lo = lo.min(v);
        hi = hi.max(v);
    }
    (lo, hi)
}

fn stat_label(stat: StatType) -> &'static str {
    match stat {
        StatType::Hp => "生命",
        StatType::Attack => "物攻",
        StatType::MagicAttack => "魔攻",
        StatType::Defense => "物防",
        StatType::MagicDefense => "魔防",
        StatType::Speed => "速度",
    }
}

/// 推算入口：壳子观测 → 31 档性格兼容性。
///
/// 空观测 ⇒ 全部性格兼容（诚实呈现零信息，由 UI 提示补充录入）。
pub fn infer_shell_nature(input: &ShellInferenceInput) -> ShellInferenceOutput {
    let mut unsupported = vec![
        "壳子速度维未建模（无实测样本），先手关系观测不参与本推算".to_string(),
    ];

    if let Some(reason) = validate(input) {
        return ShellInferenceOutput {
            verdicts: Vec::new(),
            observation_diagnostics: Vec::new(),
            unconstrained_stats: Vec::new(),
            unsupported,
            input_error: Some(reason),
            fits: Vec::new(),
        };
    }

    let natures = all_natures();
    let shells: Vec<PetStats> = natures.iter().map(|n| shell_stats(input, n)).collect();

    // 逐观测 × 逐性格 → 预测值
    let mut fits: Vec<ShellObservationFit> = Vec::new();
    let mut observation_diagnostics: Vec<String> = Vec::new();
    let mut constrained_stats: Vec<StatType> = Vec::new();
    // 每个观测对每档性格是否成立；以及它约束的是哪一维
    let mut checks: Vec<(usize, StatType, Vec<bool>)> = Vec::new();

    for (idx, obs) in input.observations.iter().enumerate() {
        let mut cumulative = 0;
        let Some(_first) = predict(input, &shells[0], obs, &mut cumulative) else {
            // 速度维：显式不支持（已记 unsupported），不参与约束
            continue;
        };
        let mut predicted = Vec::with_capacity(natures.len());
        let mut ok = Vec::with_capacity(natures.len());
        for shells_i in &shells {
            let p = predict(input, shells_i, obs, &mut cumulative).unwrap_or(0);
            predicted.push(p);
            ok.push(observation_matches(obs, p));
        }

        let stat = match obs {
            PveObservation::OurSkillDamage { skill, .. } => defense_stat_of(skill.category),
            PveObservation::WildSkillDamage { skill, .. } => attack_stat_of(skill.category),
            PveObservation::WildHpTotal { .. } | PveObservation::WildHpPercent { .. } => StatType::Hp,
            PveObservation::SpeedOrdering { .. } => continue,
        };

        if !ok.iter().any(|v| *v) {
            // 任何性格都复现不了 → 矛盾自解释
            match obs {
                PveObservation::OurSkillDamage {
                    observed_damage,
                    skill,
                    ..
                } => {
                    let (lo, hi) = reachable_range(input, stat);
                    observation_diagnostics.push(format!(
                        "观测#{idx}（我方技 {} 打壳子 {}）：壳子 {} 在 ±10% 性格三档下为 {lo}~{hi}，无法复现观测伤害 {observed_damage}——检查威力/克制/本系/效果骰/特性层数",
                        skill.name,
                        stat_label(stat),
                        stat_label(stat),
                    ));
                }
                PveObservation::WildSkillDamage {
                    observed_damage,
                    skill,
                    ..
                } => {
                    let (lo, hi) = reachable_range(input, stat);
                    observation_diagnostics.push(format!(
                        "观测#{idx}（壳子技 {} 打我方）：壳子 {} 在 ±10% 性格三档下为 {lo}~{hi}，无法复现观测伤害 {observed_damage}——检查效果骰/我方防御修正",
                        skill.name,
                        stat_label(stat),
                    ));
                }
                PveObservation::WildHpTotal { observed_hp } => {
                    let (lo, hi) = reachable_range(input, StatType::Hp);
                    observation_diagnostics.push(format!(
                        "观测#{idx}（壳子血量）：形态内生命在 ±10% 性格三档下为 {lo}~{hi}，观测量 {observed_hp} 无法复现——检查壳子类型（常规/异色/破盒）",
                        lo = lo,
                        hi = hi
                    ));
                }
                PveObservation::WildHpPercent {
                    remaining_percent, ..
                } => {
                    let (lo, hi) = reachable_range(input, StatType::Hp);
                    observation_diagnostics.push(format!(
                        "观测#{idx}（壳子剩余血量 {remaining_percent}%）：形态内生命在 ±10% 性格三档下为 {lo}~{hi}，与累计伤害对不上——检查壳子类型与累计伤害口径"
                    ));
                }
                PveObservation::SpeedOrdering { .. } => {}
            }
            continue;
        }

        if !constrained_stats.contains(&stat) {
            constrained_stats.push(stat);
        }
        let observed = match obs {
            PveObservation::OurSkillDamage {
                observed_damage, ..
            }
            | PveObservation::WildSkillDamage {
                observed_damage, ..
            } => *observed_damage,
            PveObservation::WildHpTotal { observed_hp } => *observed_hp,
            PveObservation::WildHpPercent { .. } => 0,
            PveObservation::SpeedOrdering { .. } => 0,
        };
        fits.push(ShellObservationFit {
            observation_index: idx,
            observed,
            predicted,
        });
        checks.push((idx, stat, ok));
    }

    // 逐性格汇总
    let mut verdicts = Vec::with_capacity(natures.len());
    for (ni, nature) in natures.iter().enumerate() {
        let mut compatible = true;
        let mut excluded_by = None;
        for (idx, _stat, ok) in &checks {
            if !ok[ni] {
                compatible = false;
                excluded_by = Some(*idx);
                break;
            }
        }
        verdicts.push(ShellNatureVerdict {
            nature: nature.clone(),
            compatible,
            excluded_by,
        });
    }

    // 无任何约束的维：六维里未被约束且非速度（速度恒报 unsupported 不进这里）
    let unconstrained_stats = [
        StatType::Hp,
        StatType::Attack,
        StatType::MagicAttack,
        StatType::Defense,
        StatType::MagicDefense,
    ]
    .into_iter()
    .filter(|s| !constrained_stats.contains(s))
    .collect();

    if checks.is_empty() && !input.observations.is_empty() {
        unsupported.push("没有产生任何约束：观测均为速度维或不可复现，请补充伤害/生命观测".to_string());
    }

    ShellInferenceOutput {
        verdicts,
        observation_diagnostics,
        unconstrained_stats,
        unsupported,
        input_error: None,
        fits,
    }
}

/// 便于调用的形态解析：界面里的「壳子类型」字符串 → `ShellForm`。
///
/// 与 [`hp_form_of_kind`] 同口径（污染/奇异无实测生命差异，按常规）。
pub fn form_of_kind(kind: &str) -> ShellForm {
    hp_form_of_kind(kind)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pve_nature_inference::{ObservedSkill, PveObservation};

    /// 深蓝鲸：137/44/121/125/141/50，无进化 ⇒ 终态=本体
    fn whale() -> (PetBaseStats, PetBaseStats) {
        let s = PetBaseStats::new(137, 44, 121, 125, 141, 50);
        (s, s)
    }

    fn shell_input(observations: Vec<PveObservation>) -> ShellInferenceInput {
        let (base, final_base) = whale();
        ShellInferenceInput {
            wild_base: base,
            final_base,
            wild_level: 42,
            form: ShellForm::Normal,
            observations,
        }
    }

    fn magic_skill(power: i32, type_modifier: f64, same_type: bool) -> ObservedSkill {
        ObservedSkill {
            name: "测试技".to_string(),
            power,
            category: SkillCategory::Magical,
            same_type,
            type_modifier,
            attack_defense_rank_modifier: 1.0,
            final_modifier: 1.0,
            fixed_power_delta: 0,
        }
    }

    /// 正向：给定性格生成观测 → 反推应恰好剩下该档性格（合成真值往返）。
    fn roundtrip(nature: NatureModifier) {
        let input0 = shell_input(Vec::new());
        let shells = shell_stats(&input0, &nature);
        // 我方打壳子（魔攻 166、超导 电 ×2 打水）→ 约束壳子魔防
        let skill = ObservedSkill {
            name: "超导".to_string(),
            power: 90,
            category: SkillCategory::Magical,
            same_type: false,
            type_modifier: 2.0,
            attack_defense_rank_modifier: 1.0,
            final_modifier: 1.0,
            fixed_power_delta: 0,
        };
        let attacker = probe(StatType::MagicAttack, 166);
        let skill_core = Skill::new("超导", 90, SkillCategory::Magical);
        let ctx = crate::pve_nature_inference::skill_context(60, &skill);
        let dmg = calculate_damage(&attacker, &shells, &skill_core, &ctx).damage;

        let input = shell_input(vec![PveObservation::OurSkillDamage {
            our_level: 60,
            our_offensive_stat: 166,
            skill,
            observed_damage: dmg,
        }]);
        let out = infer_shell_nature(&input);
        assert!(out.input_error.is_none(), "{:?}", out.input_error);
        assert!(
            out.observation_diagnostics.is_empty(),
            "{:?}",
            out.observation_diagnostics
        );

        let hit = out
            .verdicts
            .iter()
            .find(|v| {
                v.nature.increased_stat == nature.increased_stat
                    && v.nature.decreased_stat == nature.decreased_stat
            })
            .expect("真值性格必须在 verdicts 里");
        assert!(hit.compatible, "真值性格应兼容：{nature:?}");

        // 该观测在真值性格下的预测值必须复现观测
        let ni = out
            .verdicts
            .iter()
            .position(|v| {
                v.nature.increased_stat == nature.increased_stat
                    && v.nature.decreased_stat == nature.decreased_stat
            })
            .unwrap();
        let fit = out.fits.first().expect("应有拟合");
        assert!((fit.predicted[ni] - dmg).abs() <= 1);
    }

    #[test]
    fn roundtrip_neutral_nature() {
        roundtrip(NatureModifier::neutral());
    }

    #[test]
    fn roundtrip_magic_defense_up() {
        roundtrip(NatureModifier::new(
            Some(StatType::MagicDefense),
            Some(StatType::Attack),
        ));
    }

    #[test]
    fn roundtrip_magic_defense_down() {
        roundtrip(NatureModifier::new(
            Some(StatType::Hp),
            Some(StatType::MagicDefense),
        ));
    }

    #[test]
    fn nature_is_ten_percent_not_twenty() {
        // 壳子性格恒 ±10%：魔防↑ 的壳子魔防 = 中性 ×1.1（不是 1.2）
        let neutral = shell_stats(&shell_input(Vec::new()), &NatureModifier::neutral());
        let up = shell_stats(
            &shell_input(Vec::new()),
            &NatureModifier::new(Some(StatType::MagicDefense), Some(StatType::Attack)),
        );
        assert_eq!(neutral.magic_defense, 190);
        assert_eq!(up.magic_defense, 208);
        // 该性格的降低项是物攻 ⇒ 魔攻中性不变、物攻下降
        assert_eq!(up.magic_attack, neutral.magic_attack);
        assert!(up.attack < neutral.attack);
    }

    #[test]
    fn speed_observation_is_explicitly_unsupported() {
        let out = infer_shell_nature(&shell_input(vec![PveObservation::SpeedOrdering {
            our_speed: 220,
            ordering: crate::stat_reverse::SpeedOrdering::OurFirst,
        }]));
        assert!(out.unsupported.iter().any(|s| s.contains("速度")));
        // 速度观测不产生约束 ⇒ 全部性格兼容，但必须显式说明
        assert!(out.verdicts.iter().all(|v| v.compatible));
        assert!(out.observation_diagnostics.is_empty());
    }

    #[test]
    fn empty_observations_are_zero_information() {
        let out = infer_shell_nature(&shell_input(Vec::new()));
        assert_eq!(out.verdicts.len(), 31);
        assert!(out.verdicts.iter().all(|v| v.compatible));
        assert!(out.fits.is_empty());
    }

    #[test]
    fn contradictory_observation_gets_explanation() {
        // 观测伤害远超壳子可达范围 → 必须给诊断，禁止静默
        let out = infer_shell_nature(&shell_input(vec![PveObservation::OurSkillDamage {
            our_level: 60,
            our_offensive_stat: 166,
            skill: magic_skill(90, 2.0, false),
            observed_damage: 9999,
        }]));
        assert_eq!(out.observation_diagnostics.len(), 1);
        assert!(out.observation_diagnostics[0].contains("无法复现"));
        // 矛盾观测不应把全部性格都判为「被它排除」并给出误导性结论
        assert!(out.fits.is_empty());
    }

    #[test]
    fn hp_observation_constrains_hp_dim_only() {
        let base_hp = shell_hp_of_form(ShellForm::Normal, 137, 42, 1.0);
        let out = infer_shell_nature(&shell_input(vec![PveObservation::WildHpTotal {
            observed_hp: base_hp,
        }]));
        assert!(!out.verdicts.is_empty());
        // 生命维被约束 ⇒ 只有 hp 中性的性格兼容
        let compatible: Vec<_> = out.verdicts.iter().filter(|v| v.compatible).collect();
        assert!(!compatible.is_empty());
        for v in compatible {
            assert_ne!(v.nature.increased_stat, Some(StatType::Hp));
            assert_ne!(v.nature.decreased_stat, Some(StatType::Hp));
        }
        assert!(!out.unconstrained_stats.contains(&StatType::Hp));
        assert!(out.unconstrained_stats.contains(&StatType::Speed) == false);
    }

    #[test]
    fn zero_race_is_rejected_with_reason() {
        let mut input = shell_input(Vec::new());
        input.wild_base = PetBaseStats::new(137, 0, 121, 125, 141, 50);
        let out = infer_shell_nature(&input);
        assert!(out.input_error.is_some());
        assert!(out.verdicts.is_empty());
    }
}
