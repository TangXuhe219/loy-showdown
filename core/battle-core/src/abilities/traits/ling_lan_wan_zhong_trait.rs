use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 铃兰晚钟 — 入场自伤效果。
pub struct LingLanWanZhongTrait;

impl Trait for LingLanWanZhongTrait {
    // The first-entry flag belongs to this pet, not its current field stint.
    fn is_permanent(&self) -> bool { true }

    fn on_switch_in(&self, ctx: &mut dyn EffectContext, side_idx: usize, pet_idx: usize, _entry_type: EntryType) {
        let stacks = ctx.get_trait_buff_stacks_by_pet_idx(side_idx, pet_idx, "铃兰晚钟");
        if stacks > 0 {
            return; // 已触发过
        }
        ctx.set_trait_buff_by_pet_idx(side_idx, pet_idx, "铃兰晚钟", 1);
        let half_hp = ctx.get_current_hp_by_pet_idx(side_idx, pet_idx) / ctx.battle_rules().param_i32(648, 2);
        if half_hp > 0 {
            ctx.take_damage_by_pet_idx(side_idx, pet_idx, half_hp);
        }
    }
}
