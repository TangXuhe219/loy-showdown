use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 绒粉星光 — 敌方非本系系别血脉时，技能威力+100%。
pub struct RongFenXingGuangTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub RongFenXingGuangTrait);
impl Trait for RongFenXingGuangTrait {
    crate::balance::bind_handler!();
    fn get_power_percent_delta(&self, state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> f64 {
        let enemy = state.sides[1 - _side_idx].current_pet();
        if enemy.spec.bloodline_type.as_deref() == Some("type")
            && enemy.spec.bloodline_element.as_ref().is_some_and(|e| !enemy.spec.types.contains(e))
        { self.bound_rules().param_f64(178, 1.0) } else { 0.0 }
    }
}
