use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 机械变式 — 技能传动位置变化时，该技能能耗-1（累积，换人清空）。
pub struct JiXieBianShiTrait;

impl Trait for JiXieBianShiTrait {
    fn on_after_transmission(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let changed = ctx.get_last_transmission_changes(side_idx);
        if changed.is_empty() {
            return;
        }
        for skill_id in &changed {
            ctx.add_mechanical_variant_reduction(side_idx, skill_id, ctx.battle_rules().param_i32(633, 1));
        }
    }
}
