//! 身份锚点（勿以拼音文件名猜特性名）：官方名「盘根木」，种子库 trait_uid=373c0770a658c691。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
/// 盘根??初始生命10%，入场前草系技能回?0%生命?
pub struct PanGenMuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub PanGenMuTrait);
impl PanGenMuTrait {
    pub const INITIAL_HP_PERCENT: f64 = 0.10;
}
impl Trait for PanGenMuTrait {
    crate::balance::bind_handler!();
    fn initial_hp_percent(&self) -> f64 { self.bound_rules().param_f64(164, Self::INITIAL_HP_PERCENT) }
    fn on_ally_after_skill_damage(&self, ctx: &mut dyn EffectContext, side: usize,
        slot: usize, _: usize, skill: &BattleSkillSpec, _: f64) {
        if ctx.has_pet_ever_entered(side, slot) { return; }
        if skill.r#type == "grass" {
            let amount = ctx.get_max_hp_by_pet_idx(side, slot) * ctx.battle_rules().param_i32(660, 3) / ctx.battle_rules().param_i32(661, 10);
            ctx.heal_by_pet_idx(side, slot, amount);
        }
    }
}
