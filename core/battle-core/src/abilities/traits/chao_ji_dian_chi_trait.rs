use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

/// 超级电池：蓄电池的增强版，每入场 1 次叠加 1 层双攻+40%（永久累积）。
///
/// 数值真源 = 官方描述文本「每入场1次，获得双攻永久+40%」（种子库
/// `traits.description`）。与「蓄电池」同型，仅倍率不同（40% vs 30%）。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack` 通道（双攻）。
pub struct ChaoJiDianChiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChaoJiDianChiTrait);

impl ChaoJiDianChiTrait {
    /// 每层双攻加成倍率（0.40 = +40%）。
    pub const BONUS_PER_STACK: f64 = 0.40;
    /// 层数上限。
    pub const MAX_STACKS: i32 = 50;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "超级电池";
}

impl Trait for ChaoJiDianChiTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // 每次入场叠加 1 层双攻加成（上限 MAX_STACKS）
        let current = ctx.get_trait_buff_stacks(side_idx, Self::BUFF_KEY);
        if current >= ctx.battle_rules().param_i32(479, Self::MAX_STACKS) {
            return;
        }
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(577, 1));
    }

    /// 双攻加成通道（`attack`）：每层 +40%（永久累积，换人保留）。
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
        stacks as f64 * self.bound_rules().param_f64(132, Self::BONUS_PER_STACK)
    }
}
