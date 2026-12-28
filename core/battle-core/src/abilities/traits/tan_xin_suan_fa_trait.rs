use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 贪心算法 ?1号位传动1，使用后敌方6层灼烧?
pub struct TanXinSuanFaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TanXinSuanFaTrait);
impl Trait for TanXinSuanFaTrait {
    crate::balance::bind_handler!();
    fn get_transmission_overrides(&self, _state: &BattleState, _side_idx: usize) -> Option<std::collections::HashMap<i32, i32>> {
        let mut map = std::collections::HashMap::new();
        let mask = self.bound_rules().param_i32(872, 1);
        let amount = self.bound_rules().param_i32(873, 1);
        for pos in 0..4 {
            if mask & (1 << pos) != 0 { map.insert(pos, amount); }
        }
        Some(map)
    }
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker: usize, defender: usize,
        skill: &BattleSkillSpec, _: f64, _: i32, defeated: bool, _: i32) {
        if !defeated && crate::balance::matches_slot(ctx.get_skill_slot_position(attacker, &skill.name), ctx.battle_rules().param_i32(872, 1)) {
            ctx.add_status(defender, crate::models::status_effect::StatusType::Burn, ctx.battle_rules().param_i32(333, 6));
        }
    }
}
