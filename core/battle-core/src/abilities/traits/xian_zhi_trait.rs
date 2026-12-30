use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

/// 先知 — 回合开始时若敌方技能足够击败自己，速度+50 且双攻+50%。
///
/// 数值真源 = 官方描述文本「若敌方技能足够击败自己，回合开始时自己获得
/// 速度+50，双攻+50%」。两条通道分别落点：
/// - 速度 +50：固定值通道（[PetBattleState::effective_stats] 的 `trait_speed_flat`：
///   `预警`/`先知`/`哨兵` 每层 +50）；
/// - 双攻 +50%：百分比通道 [Trait::get_conditional_stat_bonus] 的 `attack`。
pub struct XianZhiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XianZhiTrait);

impl XianZhiTrait {
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "先知";
    /// 每层双攻加成倍率（0.50 = +50%）。
    pub const BONUS_PER_STACK: f64 = 0.50;
}

impl Trait for XianZhiTrait {
    crate::balance::bind_handler!();
    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        if ctx.would_incoming_damage_defeat(side_idx) {
            // The shared glyph reaches at least three stacks in BV1bJXUBEEHV p5.
            // add_trait_buff replaces the stored count; no confirmed game cap.
            let previous = ctx.get_trait_buff_stacks(side_idx, Self::BUFF_KEY);
            ctx.add_trait_buff(side_idx, Self::BUFF_KEY, previous.saturating_add(ctx.battle_rules().param_i32(563, 1)));
        }
    }

    /// 双攻加成通道（`attack`）：每层 +50%（速度走固定值通道，不在此返回）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0).max(0);
        stacks as f64 * self.bound_rules().param_f64(227, Self::BONUS_PER_STACK)
    }
}
