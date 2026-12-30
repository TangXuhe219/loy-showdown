use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 洄游 — 每次进入蓄力状态，全技能能耗永久 -2（累积型）。
///
/// 查询+通知型特性：引擎在进入蓄力状态时调用本钩子。
/// 每层效果：全技能有效能耗 -2，在 PetBattleState.totalCostReduction 中计算。
pub struct HuiYouTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HuiYouTrait);

impl HuiYouTrait {
    /// traitBuffs 中存储累积层数的 key。
    pub const BUFF_KEY: &'static str = "洄游";
}

impl Trait for HuiYouTrait {
    crate::balance::bind_handler!();
    fn get_self_cost_increase(&self, state: &crate::models::battle_state::BattleState, side: usize,
        _: &crate::models::battle_skill_spec::BattleSkillSpec) -> i32 {
        -state.sides[side].current_pet().trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0) * self.bound_rules().param_i32(626, 2)
    }

    fn is_permanent(&self) -> bool {
        true
    }

    fn on_enter_charging_state(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 读取当前层数，+1 后写回
        let current = ctx.get_trait_buff_stacks(side_idx, Self::BUFF_KEY);
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(627, 1));
    }
}
