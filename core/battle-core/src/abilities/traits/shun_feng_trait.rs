use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 顺风 — 若先于敌方攻击，本次技能威力 +50%。
///
/// 每次技能独立判定，不持久化到 traitBuffs。
/// 先手信息通过 `state.phase_context.current_skill_first_idx` 查询，
/// 该字段由引擎在技能阶段设置，阶段结束后置 null。
pub struct ShunFengTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShunFengTrait);

impl ShunFengTrait {
    /// 威力提升比例：+50%。
        const POWER_BONUS: f64 = 0.5;
}

impl Trait for ShunFengTrait {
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
        self.bound_rules().param_f64(217, Self::POWER_BONUS)
    }
}
