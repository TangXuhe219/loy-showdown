//! 身份锚点（勿以拼音文件名猜特性名）：官方名「盘根木」，种子库 trait_uid=373c0770a658c691。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
/// 盘根??初始生命10%，入场前草系技能回?0%生命?
pub struct PanGenMuTrait;
impl PanGenMuTrait {
    pub const INITIAL_HP_PERCENT: f64 = 0.10;
}
impl Trait for PanGenMuTrait {
    fn initial_hp_percent(&self) -> f64 { Self::INITIAL_HP_PERCENT }
    fn on_ally_after_skill_damage(&self, _ctx: &mut dyn EffectContext, _ally_idx: usize, _my_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _type_modifier: f64) {}
}