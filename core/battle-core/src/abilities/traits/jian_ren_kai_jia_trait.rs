use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// Main-skill damage only. Status ticks never enter this hook.
pub struct JianRenKaiJiaTrait;
impl Trait for JianRenKaiJiaTrait {
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        vec![crate::abilities::rule_capability::RuleCapability::random_devotion()]
    }
    fn on_after_taking_damage_mut(&self, state: &mut BattleState, _: usize,
        defender: usize, _: &BattleSkillSpec, damage: i32, _: f64, hits: i32) {
        use crate::engine::effect_context::{EffectContext, EngineContext};
        if damage > 0 {
            let include_overkill = state.rules_for_side(defender).param_i32(910, 0) != 0;
            let contacts = if include_overkill { hits } else { state.phase_context.contact_hits }.max(1);
            EngineContext::new_status(state, defender).grant_random_devotion(defender, contacts);
        }
    }
}
