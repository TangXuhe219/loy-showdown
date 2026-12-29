use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 月光审判 — 敌方首领血脉时，技能威力+100%。
/// 注意：Rust 版暂通过 has_leader_form 判断，待 bloodline 字段就绪后对齐。
pub struct YueGuangShenPanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YueGuangShenPanTrait);
impl Trait for YueGuangShenPanTrait {
    crate::balance::bind_handler!();
    fn get_power_percent_delta(&self, state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> f64 {
        let enemy = state.sides[1 - _side_idx].current_pet();
        if enemy.spec.bloodline_type.as_deref() == Some("leader") { self.bound_rules().param_f64(161, 1.0) } else { 0.0 }
    }
}
