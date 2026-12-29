use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

/// 指挥家：应对成功后，永久获得双攻+30%（累积型，无上限）。
///
/// 数值真源 = 官方描述文本「应对成功后，永久获得双攻+30%」（种子库
/// `traits.description`，L1-018 / CORR-BATTLE-003）：**不是** +20%（旧实现按参考端
/// 常量 0.20 写，本批按官方文本收敛为 0.30）。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack` 通道（双攻），
/// 换人保留（is_permanent = true，见 [crate::models::pet_battle_state::PetBattleState::clear_trait_buffs]）。
pub struct ZhiHuiJiaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhiHuiJiaTrait);

impl ZhiHuiJiaTrait {
    /// 每层双攻加成倍率（0.30 = +30%）。
    pub const BONUS_PER_STACK: f64 = 0.30;
    /// 计数器存储 key。
    pub const BUFF_KEY: &'static str = "指挥家";
}

impl Trait for ZhiHuiJiaTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_counter_success(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 应对成功时累积计数器
        let current = ctx.get_trait_buff_stacks(side_idx, Self::BUFF_KEY);
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(739, 1));
    }

    /// 双攻加成通道（`attack`）：每层 +30%（永久累积，换人保留）。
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
        stacks as f64 * self.bound_rules().param_f64(235, Self::BONUS_PER_STACK)
    }
}
