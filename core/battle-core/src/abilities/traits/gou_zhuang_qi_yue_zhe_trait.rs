use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

/// 构装契约者读取入场瞬间的敌方魔力，站场期间不跟随魔力变化。
pub struct GouZhuangQiYueZheTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GouZhuangQiYueZheTrait);
impl Trait for GouZhuangQiYueZheTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(&self, ctx: &mut dyn EffectContext, side: usize, _slot: usize, _entry: EntryType) {
        let enabled = ctx.get_lives(ctx.opponent_index(side)) == ctx.battle_rules().param_i32(487, 1);
        ctx.add_trait_buff(side, "构装契约者", i32::from(enabled));
    }

    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat == "defense" && pet.trait_buffs.get("构装契约者") == Some(&1) { self.bound_rules().param_f64(136, 1.0) } else { 0.0 }
    }
}
