use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 安眠：全技能能耗+2，回合末回复5%生命+能量。
pub struct AnMianTrait;
impl Trait for AnMianTrait {
    fn get_self_cost_increase(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> i32 { 2 }
    fn on_turn_end(&self, _ctx: &mut dyn EffectContext, _side_idx: usize) {}
}