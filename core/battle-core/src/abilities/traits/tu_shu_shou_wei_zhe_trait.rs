use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

/// 图书守卫者 — 入场时若己方剩余生命格（魔力值）为 1，自己获得双攻+100%。
///
/// 数值真源 = 官方描述文本「入场时，若自己魔力值为1，自己获得双攻+100%」。
/// 入场快照型：`on_switch_in` 时判定并写入 `trait_buffs['图书守卫者'] = 1`，
/// 换人经 [PetBattleState::clear_trait_buffs] 清空（非永久，重新入场重新判定）。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack` 通道（双攻）。
pub struct TuShuShouWeiZheTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TuShuShouWeiZheTrait);

impl TuShuShouWeiZheTrait {
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "图书守卫者";
    /// 每层双攻加成倍率（1.00 = +100%）。
    pub const BONUS_PER_STACK: f64 = 1.00;
}

impl Trait for TuShuShouWeiZheTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(&self, ctx: &mut dyn EffectContext, side_idx: usize, _pet_idx: usize, _entry_type: EntryType) {
        if ctx.get_lives(side_idx) != ctx.battle_rules().param_i32(704, 1) {
            return;
        }
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, 1);
    }

    /// 双攻加成通道（`attack`）：每层 +100%（入场快照，换人清空）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" {
            return 0.0;
        }
        let stacks = pet
            .trait_buffs
            .get(Self::BUFF_KEY)
            .copied()
            .unwrap_or(0)
            .max(0);
        stacks as f64 * self.bound_rules().param_f64(222, Self::BONUS_PER_STACK)
    }
}
