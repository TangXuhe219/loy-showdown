use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 破空 — 若先于敌方攻击，本次技能威力 +75%。
///
/// 与"顺风"同通道（traitPowerPercentDelta），仅比例不同。
/// 每次技能独立判定，不持久化到 traitBuffs。
pub struct PoKongTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub PoKongTrait);

impl PoKongTrait {
    /// 威力提升比例：+75%。
        const POWER_BONUS: f64 = 0.75;
}

impl Trait for PoKongTrait {
    crate::balance::bind_handler!();
    fn get_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        // (trait condition)
        if state.phase_context.current_skill_first_idx != Some(side_idx) {
            return 0.0;
        }
        self.bound_rules().param_f64(166, Self::POWER_BONUS)
    }
}
