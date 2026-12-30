use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

/// 蓄电池：每入场 1 次，永久获得双攻+30%（累积型，上限 50 层）。
///
/// 数值真源 = 官方描述文本「每入场1次，永久获得双攻+30%」（种子库
/// `traits.description`，L1-018 / CORR-BATTLE-003）：**不是** +20%（旧实现按参考端
/// 常量 0.20 写，与官方文本不符，本批按官方文本收敛为 0.30）。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack` 通道（双攻）。
pub struct XuDianChiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XuDianChiTrait);

impl XuDianChiTrait {
    /// 每层双攻加成倍率（0.30 = +30%）。
    pub const BONUS_PER_STACK: f64 = 0.30;
    /// 层数上限。
    pub const MAX_STACKS: i32 = 50;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "蓄电池";
}

impl Trait for XuDianChiTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // 记录入场标记，下场时据此叠加层数
        let stacks = ctx.get_trait_buff_stacks_by_pet_idx(side_idx, pet_idx, Self::BUFF_KEY);
        if stacks < ctx.battle_rules().param_i32(826, Self::MAX_STACKS) {
            ctx.set_trait_buff_by_pet_idx(side_idx, pet_idx, Self::BUFF_KEY, stacks + ctx.battle_rules().param_i32(717, 1));
        }
    }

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
        stacks as f64 * self.bound_rules().param_f64(228, Self::BONUS_PER_STACK)
    }
}
