//! 军师建议呈现语义（ADR-460 D4）：「这个数字能不能给用户看」的判定**单点在 Rust**。
//!
//! 当前实际实现效果：
//! - **单动作充分性三态**：`insufficient`（访问数 < [`MIN_VISITS_FOR_RATE`]，只显示访问
//!   次数与「样本不足」，不显示百分比）/ `normal` / `high_confidence`（访问数 ≥
//!   [`HIGH_CONFIDENCE_VISITS`]——高访问数下的 0% / 100% 是真实结论，照常显示）。
//!   饱和**逐动作**判定：不再有「一个动作饱和即整表清空」。
//! - **整体充分性**：`insufficient`（仍有合法动作未被访问，或模拟数 < [`SUFFICIENT_SIMS`]）
//!   / `sufficient` / `converged`（推荐动作的 Wilson 95% 置信下界高于次优动作的上界——
//!   只是展示标记，不用于停止搜索）。
//! - **平局裁决**：最高 Q 的动作是换人、且存在 Q 与之相差 < [`TIE_TOLERANCE`] 的非换人
//!   动作时，推荐该非换人动作（换人有状态代价，平局不优先）；**只在两者的样本都足以
//!   显示胜率时才裁决**（样本不足的 Q 是噪声，不能作为改选依据）。原 TS / Kotlin 侧的
//!   同义规则下沉到此处，两端只消费结果。
//! - **摘要胜率与动作表同源**：[`summary_win_pct`] 与 [`display_win_rate`] 用同一充分性判定，
//!   首选动作样本不足时摘要不写百分比。
//! - **只有一个合法动作的决策点不特殊处理**（用户 2026-12-07 裁定）：访问数够了显示这个
//!   动作自己的胜率，不够显示访问次数与「样本不足」；没有「唯一可用动作」一类专门文案。
//!
//! 三个阈值是具名常量，初值为设计值；**[TODO] 按回放语料标定**（ADR-460 D4.1）。
//! 本模块是纯函数（无 IO、无随机数、不依赖会话），可脱离平台单测（L2-004）。

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use serde::{Deserialize, Serialize};

/// 单动作胜率可显示所需的最少访问次数。[TODO] 按回放语料标定。
pub const MIN_VISITS_FOR_RATE: u32 = 30;
/// 单动作达到「高置信」的最少访问次数。[TODO] 按回放语料标定。
pub const HIGH_CONFIDENCE_VISITS: u32 = 200;
/// 主卡可给「推荐」所需的最少模拟次数（另需全部合法动作均有访问）。[TODO] 按回放语料标定。
pub const SUFFICIENT_SIMS: u32 = 200;
/// 平局裁决的容差（胜率小数）：两个动作的 Q 相差小于它即视为平局。
pub const TIE_TOLERANCE: f64 = 0.01;
/// 自由回合窗口下，铺场/强化技与最优纯输出技允许的 Q 差（胜率小数）。
///
/// 对手能量不足以使用任何真实技能（只能聚能/换人）时，本回合是确定性可算的「安全
/// 铺场窗口」（职业选手审计 G3）。纯输出与铺场技的胜率差在该容差内时优先铺场技；
/// 差得更多（例如可斩杀/明显收益更高）仍保留纯输出。
pub const FREE_TURN_SETUP_TOLERANCE: f64 = 0.02;
/// Wilson 置信区间的 z 值（95%）。
const WILSON_Z: f64 = 1.96;

/// 对手当前是否处于「自由回合」：其**合法动作**里没有任何真实技能——
/// 只能换人 / 聚能 / 共鸣 / 等待（真实技能 = 非通用聚能、非占位「撞击」）。
///
/// 返回 `Some(对手当前能量)`；以下情况返回 `None`（不猜）：
/// - 对手技能面未知（连一个非占位真实技能都没有——占位「撞击」不算）；
/// - 对手有任意可用真实技能（能量足够且未在冷却/蓄力/眩晕封锁）。
pub fn opponent_free_turn(state: &BattleState, opp_side: usize) -> Option<i32> {
    let side = state.sides.get(opp_side)?;
    let pet = side.pets.get(side.current_idx)?;
    if pet.fainted || pet.is_placeholder {
        return None;
    }
    let skills = battle_core::engine::runtime_skills_for_side(state, opp_side);
    let has_known_real_skill = skills
        .iter()
        .any(|s| !s.is_common && !s.name.trim().is_empty() && s.name != "撞击");
    if !has_known_real_skill {
        return None;
    }
    let actions = battle_core::engine::legal_action_generator::LegalActionGenerator
        .generate_actions(state, opp_side);
    let has_usable_real_skill = actions.iter().any(|a| match a {
        BattleAction::UseSkill { skill_index, .. } => skills.get(*skill_index).is_some_and(|s| {
            !s.is_common && !s.name.trim().is_empty() && s.name != "撞击"
        }),
        _ => false,
    });
    if has_usable_real_skill {
        None
    } else {
        Some(pet.energy)
    }
}

/// 是否为「浪费的聚能」：当前能量已达聚能浪费阈值（与 `ActionPruner` R2 同源 8.0）
/// 或已满上限 ⇒ 聚能只回 0~2 能量，不应作为推荐动作。
pub fn is_wasteful_gather(state: &BattleState, side_idx: usize, action: &BattleAction) -> bool {
    let BattleAction::UseSkill { skill_index, .. } = action else {
        return false;
    };
    let Some(side) = state.sides.get(side_idx) else {
        return false;
    };
    let Some(pet) = side.pets.get(side.current_idx) else {
        return false;
    };
    let skills = battle_core::engine::runtime_skills_for_side(state, side_idx);
    let Some(skill) = skills.get(*skill_index) else {
        return false;
    };
    if !skill.is_common {
        return false;
    }
    pet.energy as f64 >= crate::payoff_matrix::PayoffMatrixBuilder::DEFAULT_GATHER_THRESHOLD
        || pet.energy >= pet.energy_cap
}

/// 是否为「铺场/强化」候选动作：非通用、非占位的状态技能（不含纯伤害/防御/换人/聚能）。
pub fn is_support_setup_action(
    state: &BattleState,
    side_idx: usize,
    action: &BattleAction,
) -> bool {
    let BattleAction::UseSkill {
        skill_index,
        use_resonance: false,
        ..
    } = action
    else {
        return false;
    };
    let skills = battle_core::engine::runtime_skills_for_side(state, side_idx);
    let Some(skill) = skills.get(*skill_index) else {
        return false;
    };
    !skill.is_common
        && !skill.name.trim().is_empty()
        && skill.name != "撞击"
        && skill.is_status()
        && skill.power <= 0
}

/// 单动作样本充分性。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RateSufficiency {
    /// 样本不足：不显示百分比。
    Insufficient,
    Normal,
    HighConfidence,
}

impl RateSufficiency {
    pub fn as_str(self) -> &'static str {
        match self {
            RateSufficiency::Insufficient => "insufficient",
            RateSufficiency::Normal => "normal",
            RateSufficiency::HighConfidence => "high_confidence",
        }
    }
}

/// 整体样本充分性。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverallSufficiency {
    /// 尚不可给「推荐」：有动作未被访问，或模拟数未达 [`SUFFICIENT_SIMS`]。
    Insufficient,
    Sufficient,
    /// 推荐动作已与次优动作统计分离（展示标记）。
    Converged,
}

impl OverallSufficiency {
    pub fn as_str(self) -> &'static str {
        match self {
            OverallSufficiency::Insufficient => "insufficient",
            OverallSufficiency::Sufficient => "sufficient",
            OverallSufficiency::Converged => "converged",
        }
    }
}

/// 已排序的动作样本（调用方按 Q 降序给出；并列时的次序由调用方的稳定排序决定）。
#[derive(Debug, Clone, Copy)]
pub struct RankedAction<'a> {
    pub action: &'a BattleAction,
    /// 根层访问次数。
    pub visits: u32,
    /// 平均回报 Q（己方视角 [0,1]）。`visits = 0` 时无意义，调用方填 0.0。
    pub win_rate: f64,
}

/// 单动作充分性：只看访问次数。
pub fn rate_sufficiency(visits: u32) -> RateSufficiency {
    if visits < MIN_VISITS_FOR_RATE {
        RateSufficiency::Insufficient
    } else if visits >= HIGH_CONFIDENCE_VISITS {
        RateSufficiency::HighConfidence
    } else {
        RateSufficiency::Normal
    }
}

/// 可显示给用户的动作胜率；样本不足 ⇒ `None`（消费端显示访问次数与「样本不足」）。
///
/// 0.0 / 1.0 在样本充足时照常返回（高访问数下的饱和是真实结论，不是噪声）。
pub fn display_win_rate(visits: u32, win_rate: f64) -> Option<f64> {
    match rate_sufficiency(visits) {
        RateSufficiency::Insufficient => None,
        _ => Some(win_rate),
    }
}

/// 摘要里的胜率百分比（与 [`display_win_rate`] 同一充分性判定）；样本不足 ⇒ `None`。
pub fn summary_win_pct(visits: u32, win_rate: f64) -> Option<i32> {
    display_win_rate(visits, win_rate).map(|r| (r * 100.0) as i32)
}

/// Wilson 置信区间（95%）。把 [0,1] 回报按比例处理；连续回报的方差不超过二值回报，
/// 故区间偏保守。`visits = 0` ⇒ `None`。返回 `(下界, 上界)`，夹在 [0,1]。
pub fn wilson_interval(win_rate: f64, visits: u32) -> Option<(f64, f64)> {
    if visits == 0 {
        return None;
    }
    let n = f64::from(visits);
    let p = win_rate.clamp(0.0, 1.0);
    let z2 = WILSON_Z * WILSON_Z;
    let denom = 1.0 + z2 / n;
    let center = (p + z2 / (2.0 * n)) / denom;
    let half = WILSON_Z * (p * (1.0 - p) / n + z2 / (4.0 * n * n)).sqrt() / denom;
    Some(((center - half).clamp(0.0, 1.0), (center + half).clamp(0.0, 1.0)))
}

/// 是否换人动作。
pub fn is_switch(action: &BattleAction) -> bool {
    matches!(action, BattleAction::SwitchPet { .. })
}

/// 换入目标是否带「迅捷入场」收益（主动换入当回合自动释放迅捷技，需能量足够）。
///
/// 平局裁决「换人有状态代价，平局优先出招」只在普通换人消耗整回合时成立；换入带
/// 迅捷技（技能自带 is_swift / 永久或一次性授予；飓风按翼系队友同名技能判定）时，
/// 换人回合新宠仍会自动放技能，代价更低——此时即使换人 Q 略高也不应被平局裁决降级。
///
/// 说明：`pet_index` 是 `BattleAction::SwitchPet` 的目标下标（side.pets 下标）。
/// 判定为保守近似：要求对应技能能量足够（与 `check_swift` 同门槛）。
pub fn switch_entry_has_swift(state: &BattleState, side_idx: usize, pet_index: usize) -> bool {
    let Some(side) = state.sides.get(side_idx) else {
        return false;
    };
    let Some(pet) = side.pets.get(pet_index) else {
        return false;
    };
    if pet.fainted || pet.is_placeholder {
        return false;
    }
    let has_energy = |s: &battle_core::models::battle_skill_spec::BattleSkillSpec| {
        pet.energy >= s.energy_cost.max(0)
    };
    let granted_swift = |name: &str| {
        pet.permanent_swift_skill_names.contains(&name.to_string())
            || pet
                .skill_overrides
                .get(name)
                .map(|o| o.is_swift_granted)
                .unwrap_or(false)
    };
    for s in pet.runtime_skills() {
        if (s.is_swift || granted_swift(&s.name)) && has_energy(&s) {
            return true;
        }
    }
    // 飓风：其他翼系队友携带同名技能时，该技能入场自动释放迅捷。
    if pet.spec.trait_name.as_deref() == Some("飓风") {
        let wing_skill_names: Vec<String> = side
            .pets
            .iter()
            .enumerate()
            .filter(|(i, ally)| {
                *i != pet_index
                    && !ally.fainted
                    && ally.spec.types.iter().any(|t| t == "flying")
            })
            .flat_map(|(_, ally)| ally.spec.skills.iter().map(|s| s.name.clone()))
            .collect();
        for s in pet.runtime_skills() {
            if wing_skill_names.iter().any(|n| n == &s.name) && has_energy(&s) {
                return true;
            }
        }
    }
    false
}

/// 推荐动作的选择结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecommendationPick {
    /// 在排序列表里的下标。
    pub index: usize,
    /// `true` = 触发了平局裁决（最高 Q 是换人，改选同档的非换人动作）。
    pub tie_break: bool,
}

/// 从按 Q 降序的动作表里选推荐动作（平局裁决，ADR-460 D4.3）。
///
/// - 最高 Q 不是换人 ⇒ 原样选它；
/// - 最高 Q 是换人 ⇒ **只有它与候选动作的样本都足以显示胜率**（访问数 ≥
///   [`MIN_VISITS_FOR_RATE`]）时才裁决：依次看后续的非换人动作，Q 与之相差 <
///   [`TIE_TOLERANCE`] 即视为平局，改选它；第一个样本足够的动作不满足时，之后的 Q 只会更低，
///   不再看。
/// - 空表 ⇒ 下标 0（调用方自行处理空表）。
///
/// 为什么要求样本足够：平局裁决比较的是两个 Q 的数值，样本不足的 Q 是噪声（1 次访问的
/// 动作 Q 恒为 0 / 0.5 / 1）。否则会出现「推荐了一个只有 1 次访问、连自己胜率都不可显示
/// 的动作」，或「全表都是 1/1 = 100% 时被改选」——正是预算饿死期的老症状。
pub fn pick_recommended(ranked: &[RankedAction<'_>]) -> RecommendationPick {
    let pick_none = RecommendationPick {
        index: 0,
        tie_break: false,
    };
    let Some(top) = ranked.first() else {
        return pick_none;
    };
    if !is_switch(top.action) || top.visits < MIN_VISITS_FOR_RATE {
        return pick_none;
    }
    for (i, cand) in ranked.iter().enumerate().skip(1) {
        if is_switch(cand.action) || cand.visits < MIN_VISITS_FOR_RATE {
            continue;
        }
        if top.win_rate - cand.win_rate < TIE_TOLERANCE {
            return RecommendationPick {
                index: i,
                tie_break: true,
            };
        }
        break;
    }
    pick_none
}

/// 整体充分性。
///
/// `ranked` = 全部根层动作（按 Q 降序），`recommended` = [`pick_recommended`] 选出的下标。
/// - 任一动作未被访问，或 `simulations < SUFFICIENT_SIMS` ⇒ [`OverallSufficiency::Insufficient`]；
/// - 推荐动作与其余动作里 Q 最高者的 Wilson 95% 区间不重叠（推荐的下界更高）⇒
///   [`OverallSufficiency::Converged`]；
/// - 其余 ⇒ [`OverallSufficiency::Sufficient`]。
pub fn overall_sufficiency(
    ranked: &[RankedAction<'_>],
    recommended: usize,
    simulations: u32,
) -> OverallSufficiency {
    let Some(rec) = ranked.get(recommended) else {
        return OverallSufficiency::Insufficient;
    };
    if ranked.iter().any(|r| r.visits == 0) || simulations < SUFFICIENT_SIMS {
        return OverallSufficiency::Insufficient;
    }
    let Some(other) = ranked
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != recommended)
        .map(|(_, r)| r)
        .max_by(|a, b| a.win_rate.total_cmp(&b.win_rate))
    else {
        // 只有一个合法动作：没有可比对象，样本够了即视为已分离。
        return OverallSufficiency::Converged;
    };
    // 「推荐更好」这件事本身已由 Q 的排序给出；这里只问两个区间是否**不重叠**
    // （推荐的下界高于次优的上界）。重叠 = 尚未分离，只标 sufficient。
    let separated = match (
        wilson_interval(rec.win_rate, rec.visits),
        wilson_interval(other.win_rate, other.visits),
    ) {
        (Some((rec_lower, _)), Some((_, other_upper))) => rec_lower > other_upper,
        _ => false,
    };
    if separated {
        OverallSufficiency::Converged
    } else {
        OverallSufficiency::Sufficient
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn use_skill(index: usize) -> BattleAction {
        BattleAction::UseSkill {
            skill_index: index,
            use_resonance: false,
            skill_choice: None,
        }
    }

    fn switch(pet_index: usize) -> BattleAction {
        BattleAction::SwitchPet {
            pet_index,
            use_resonance: false,
        }
    }

    fn row(action: &BattleAction, visits: u32, win_rate: f64) -> RankedAction<'_> {
        RankedAction {
            action,
            visits,
            win_rate,
        }
    }

    #[test]
    fn rate_sufficiency_thresholds() {
        assert_eq!(rate_sufficiency(0), RateSufficiency::Insufficient);
        assert_eq!(rate_sufficiency(MIN_VISITS_FOR_RATE - 1), RateSufficiency::Insufficient);
        assert_eq!(rate_sufficiency(MIN_VISITS_FOR_RATE), RateSufficiency::Normal);
        assert_eq!(
            rate_sufficiency(HIGH_CONFIDENCE_VISITS - 1),
            RateSufficiency::Normal
        );
        assert_eq!(
            rate_sufficiency(HIGH_CONFIDENCE_VISITS),
            RateSufficiency::HighConfidence
        );
    }

    /// ADR-460 D4.2：饱和逐动作判定——低访问数下 0% / 100% 不显示；高访问数下照常显示。
    #[test]
    fn saturation_is_judged_per_action() {
        assert_eq!(display_win_rate(3, 1.0), None, "3 次访问的 100% 是噪声，不显示");
        assert_eq!(display_win_rate(2, 0.0), None);
        let high = display_win_rate(500, 1.0).expect("高访问数应可显示");
        assert!((high - 1.0).abs() < 1e-12);
        assert_eq!(rate_sufficiency(500), RateSufficiency::HighConfidence);
    }

    #[test]
    fn summary_pct_shares_the_rate_gate() {
        assert_eq!(summary_win_pct(10, 0.9), None);
        assert_eq!(summary_win_pct(100, 0.6234), Some(62));
        assert_eq!(summary_win_pct(100, 0.0), Some(0));
    }

    #[test]
    fn wilson_interval_bounds() {
        assert_eq!(wilson_interval(0.5, 0), None);
        // 30/30 全胜：下界约 0.887、上界为 1。
        let (lo, hi) = wilson_interval(1.0, 30).unwrap();
        assert!((lo - 0.8867).abs() < 0.001, "lower={lo}");
        assert!((hi - 1.0).abs() < 1e-9, "upper={hi}");
        // 区间宽度随样本收窄，且始终夹在 [0,1]。
        let (lo1, hi1) = wilson_interval(0.5, 100).unwrap();
        let (lo2, hi2) = wilson_interval(0.5, 400).unwrap();
        assert!(lo2 > lo1 && hi2 < hi1, "样本越多区间越窄");
        assert!(lo1 >= 0.0 && hi1 <= 1.0);
        // 越界输入被夹紧，不产生 NaN。
        let (lo3, hi3) = wilson_interval(1.7, 50).unwrap();
        assert!(lo3 <= hi3 && hi3 <= 1.0);
    }

    #[test]
    fn tie_break_prefers_non_switch_within_tolerance() {
        let s = switch(1);
        let a = use_skill(0);
        // 换人 Q=0.62，技能 Q=0.615（相差 0.5pp）⇒ 平局，改选技能。
        let ranked = [
            row(&s, 40, 0.62),
            row(&a, 40, 0.615),
        ];
        assert_eq!(
            pick_recommended(&ranked),
            RecommendationPick {
                index: 1,
                tie_break: true
            }
        );
        // 换人 Q=0.62，技能 Q=0.60（相差 2pp）⇒ 不是平局，保留换人。
        let ranked = [row(&s, 40, 0.62), row(&a, 40, 0.60)];
        assert_eq!(
            pick_recommended(&ranked),
            RecommendationPick {
                index: 0,
                tie_break: false
            }
        );
    }

    #[test]
    fn tie_break_only_when_top_is_switch_and_both_sides_have_enough_visits() {
        let s = switch(1);
        let a = use_skill(0);
        // 最高 Q 是技能 ⇒ 原样。
        let ranked = [row(&a, 40, 0.62), row(&s, 40, 0.615)];
        assert!(!pick_recommended(&ranked).tie_break);
        // 候选技能未被访问（Q=0 占位）⇒ 不算平局，保留换人。
        let ranked = [row(&s, 5, 0.005), row(&a, 0, 0.0)];
        let pick = pick_recommended(&ranked);
        assert_eq!(pick.index, 0);
        assert!(!pick.tie_break);
        // 样本不足的 Q 是噪声：候选只有 3 次访问、Q 恰好与榜首相差 <1% ⇒ 不改选
        // （改选会推荐一个连自己胜率都不可显示的动作）。
        let ranked = [row(&s, 40, 1.0), row(&a, 3, 1.0)];
        let pick = pick_recommended(&ranked);
        assert_eq!(pick.index, 0, "候选样本不足时不得平局改选");
        assert!(!pick.tie_break);
        // 榜首换人自己样本不足 ⇒ 同样不裁决。
        let ranked = [row(&s, 12, 1.0), row(&a, 40, 1.0)];
        assert!(!pick_recommended(&ranked).tie_break);
        // 样本不足的候选被跳过，继续看后面样本足够的非换人动作。
        let b = use_skill(1);
        let ranked = [row(&s, 40, 0.50), row(&a, 4, 0.499), row(&b, 40, 0.495)];
        assert_eq!(
            pick_recommended(&ranked),
            RecommendationPick {
                index: 2,
                tie_break: true
            }
        );
        // 换人之后先出现另一个换人（跳过），再出现同档技能 ⇒ 选技能。
        let s2 = switch(2);
        let ranked = [row(&s, 40, 0.50), row(&s2, 40, 0.499), row(&a, 40, 0.495)];
        assert_eq!(
            pick_recommended(&ranked),
            RecommendationPick {
                index: 2,
                tie_break: true
            }
        );
        // 空表不 panic。
        assert_eq!(pick_recommended(&[]).index, 0);
    }

    #[test]
    fn overall_sufficiency_three_states() {
        let a = use_skill(0);
        let b = use_skill(1);
        // 有动作未被访问。
        let ranked = [row(&a, 60, 0.7), row(&b, 0, 0.0)];
        assert_eq!(
            overall_sufficiency(&ranked, 0, 500),
            OverallSufficiency::Insufficient
        );
        // 模拟数不足。
        let ranked = [row(&a, 30, 0.7), row(&b, 20, 0.4)];
        assert_eq!(
            overall_sufficiency(&ranked, 0, SUFFICIENT_SIMS - 1),
            OverallSufficiency::Insufficient
        );
        // 样本够、区间重叠。
        let ranked = [row(&a, 120, 0.52), row(&b, 100, 0.50)];
        assert_eq!(
            overall_sufficiency(&ranked, 0, SUFFICIENT_SIMS),
            OverallSufficiency::Sufficient
        );
        // 样本够、已分离（0.80 vs 0.40，各 200 次）。
        let ranked = [row(&a, 200, 0.80), row(&b, 200, 0.40)];
        assert_eq!(
            overall_sufficiency(&ranked, 0, 400),
            OverallSufficiency::Converged
        );
        // 只有一个合法动作：样本够即视为已分离。
        let ranked = [row(&a, 200, 0.5)];
        assert_eq!(
            overall_sufficiency(&ranked, 0, 200),
            OverallSufficiency::Converged
        );
        // 推荐下标越界 / 空表。
        assert_eq!(
            overall_sufficiency(&[], 0, 1000),
            OverallSufficiency::Insufficient
        );
    }

    fn skill(name: &str, power: i32, category: &str, cost: i32, common: bool) -> battle_core::models::battle_skill_spec::BattleSkillSpec {
        battle_core::models::battle_skill_spec::BattleSkillSpec {
            id: name.to_string(),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: category.to_string(),
            energy_cost: cost,
            is_common: common,
            ..Default::default()
        }
    }

    fn state2(
        my_energy: i32,
        my_skills: Vec<battle_core::models::battle_skill_spec::BattleSkillSpec>,
        opp_energy: i32,
        opp_skills: Vec<battle_core::models::battle_skill_spec::BattleSkillSpec>,
    ) -> BattleState {
        use battle_core::models::battle_pet_spec::BattlePetSpec;
        use battle_core::models::battle_state::BattleSide;
        use battle_core::models::pet_battle_state::PetBattleState;
        let mk = |skills, energy| {
            let spec = BattlePetSpec {
                id: "p".to_string(),
                name: "p".to_string(),
                types: vec!["normal".to_string()],
                skills,
                ..Default::default()
            };
            PetBattleState::new(spec, 1, 400, energy, 10)
        };
        let mut st = BattleState::default();
        st.sides = vec![
            BattleSide { pets: vec![mk(my_skills, my_energy)], current_idx: 0, lives: 4, ..Default::default() },
            BattleSide { pets: vec![mk(opp_skills, opp_energy)], current_idx: 0, lives: 4, ..Default::default() },
        ];
        st
    }

    #[test]
    fn free_turn_requires_known_face_and_no_usable_real_skill() {
        let opp_skills = || vec![
            skill("火云车", 140, "physical", 5, false),
            skill("跌落", 120, "physical", 3, false),
        ];
        // 能量 1 < 最低能耗 3 ⇒ 自由回合。
        let st = state2(10, vec![skill("疫病吐息", 0, "status", 3, false)], 1, opp_skills());
        assert_eq!(opponent_free_turn(&st, 1), Some(1));
        // 能量 3 可用「跌落」⇒ 不是自由回合。
        let st = state2(10, vec![skill("疫病吐息", 0, "status", 3, false)], 3, opp_skills());
        assert_eq!(opponent_free_turn(&st, 1), None);
        // 技能面未知（只有占位「撞击」）⇒ 不猜自由回合。
        let st = state2(
            10,
            vec![skill("疫病吐息", 0, "status", 3, false)],
            0,
            vec![skill("撞击", 40, "physical", 2, false)],
        );
        assert_eq!(opponent_free_turn(&st, 1), None);
    }

    #[test]
    fn wasteful_gather_only_for_common_skill_at_high_energy() {
        let kit = || vec![skill("不可接触", 0, "defense", 1, false)];
        let st = state2(9, kit(), 10, kit());
        // runtime_skills = 携带技能 + 聚能(extra) ⇒ 聚能下标 = 1。
        let gather = use_skill(1);
        assert!(is_wasteful_gather(&st, 0, &gather), "9/10 能量聚能仅 +1 → 浪费");
        assert!(!is_wasteful_gather(&st, 0, &use_skill(0)), "非通用技能不判浪费");
        let st7 = state2(7, kit(), 10, kit());
        assert!(!is_wasteful_gather(&st7, 0, &gather), "7/10 能量聚能仍可用");
        let st10 = state2(10, kit(), 10, kit());
        assert!(is_wasteful_gather(&st10, 0, &gather), "满能量恒浪费");
    }

    #[test]
    fn support_setup_action_matches_status_non_common_only() {
        let st = state2(
            10,
            vec![
                skill("疫病吐息", 0, "status", 3, false),
                skill("天洪", 150, "magical", 7, false),
                skill("不可接触", 0, "defense", 1, false),
            ],
            1,
            vec![skill("撞击", 40, "physical", 2, false)],
        );
        assert!(is_support_setup_action(&st, 0, &use_skill(0)));
        assert!(!is_support_setup_action(&st, 0, &use_skill(1)));
        assert!(!is_support_setup_action(&st, 0, &use_skill(2)));
        assert!(!is_support_setup_action(&st, 0, &use_skill(3)), "聚能（通用）不是铺场技");
    }

    #[test]
    fn switch_entry_has_swift_detects_swift_skill_and_energy() {
        let mut st = state2(
            10,
            vec![skill("撞击", 40, "physical", 2, false)],
            10,
            vec![skill("撞击", 40, "physical", 2, false)],
        );
        let mut bench = st.sides[0].pets[0].clone();
        bench.instance_id = 2;
        bench.spec.name = "翼王".to_string();
        let mut swift = skill("飞羽", 0, "status", 1, false);
        swift.is_swift = true;
        bench.spec.skills = vec![swift];
        bench.energy = 1;
        st.sides[0].pets.push(bench);
        assert!(switch_entry_has_swift(&st, 0, 1), "带迅捷技且能量足够");
        st.sides[0].pets[1].energy = 0;
        assert!(!switch_entry_has_swift(&st, 0, 1), "能量不足不触发迅捷");
        assert!(!switch_entry_has_swift(&st, 0, 0), "当前宠非迅捷");
    }
}
