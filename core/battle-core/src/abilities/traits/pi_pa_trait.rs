//! 身份锚点（勿以拼音文件名猜特性名）：官方名「噼啪噼啪！」，种子库 trait_uid=3109fda48d3115fb。
use crate::abilities::r#trait::{EntryType, Trait};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::engine::effect_context::EffectContext;

/// First completed skill receives an extra use through resolve_extra_uses.
pub struct PiPaTrait;

impl Trait for PiPaTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        ctx.add_trait_buff(side_idx, "噼啪！", 1);
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, side: usize,
        _: usize, _: &BattleSkillSpec, _: f64, _: i32, _: bool, _: i32) {
        if ctx.get_trait_name_of(side).as_deref() != Some("噼啪噼啪！") { return; }
        let turn = ctx.get_turn();
        if ctx.get_trait_buff_stacks(side, "噼啪！") > 0 {
            ctx.add_trait_buff(side, "噼啪噼啪_首次行动", turn);
        }
        if ctx.get_trait_buff_stacks(side, "噼啪噼啪_首次行动") == turn {
            ctx.gain_energy(side, ctx.battle_rules().param_i32(223, 2));
        }
    }
}
