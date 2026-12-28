use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 安眠：全技能能耗+2，回合末回复5%生命+能量。
pub struct AnMianTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub AnMianTrait);
impl Trait for AnMianTrait {
    crate::balance::bind_handler!();
    fn get_self_cost_increase(&self, state: &BattleState, _: usize, _: &BattleSkillSpec) -> i32 {
        if state.kingdom_night { self.bound_rules().param_i32(0, 2) } else { 0 }
    }
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side: usize) {
        if !ctx.kingdom_night() { return; }
        let hp = ctx.get_max_hp(side) / ctx.battle_rules().param_i32(564, 20);
        ctx.heal(side, hp);
        ctx.gain_energy(side, ctx.battle_rules().param_i32(1, 1));
    }
}
