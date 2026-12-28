use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 贪心算法 ?1号位传动1，使用后敌方6层灼烧?
pub struct TanXinSuanFaTrait;
impl Trait for TanXinSuanFaTrait {
    fn get_transmission_overrides(&self, _state: &BattleState, _side_idx: usize) -> Option<std::collections::HashMap<i32, i32>> {
        let mut map = std::collections::HashMap::new(); map.insert(0, 1); Some(map)
    }
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker: usize, defender: usize,
        skill: &BattleSkillSpec, _: f64, _: i32, defeated: bool, _: i32) {
        if !defeated && ctx.get_skill_slot_position(attacker, &skill.name) == Some(0) {
            ctx.add_status(defender, crate::models::status_effect::StatusType::Burn, ctx.battle_rules().param_i32(333, 6));
        }
    }
}