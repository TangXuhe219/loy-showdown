use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 整点报时 — 每场战斗 1 次，回合结束时，若自己累计消耗的能量恰好为 12，
/// 则回满能量和生命。
///
/// 数值真源 = 种子库官方文本（L1-018）。判定/去重口径（对齐参考端）：
/// - 查询 `BattleState.total_energy_spent`（本场累计**实际扣除**的能量，
///   由引擎各损耗点经 `lose_energy` 返回值累加）；
/// - **恰好等于 12** 触发（>12 或 <12 均不触发）；
/// - 每场 1 次：`trait_buffs['zhengdian_triggered'] = 1` 去重。
pub struct ZhengDianBaoShiTrait;

impl ZhengDianBaoShiTrait {
    /// 触发阈值：累计消耗能量恰好等于此值。
    pub const TRIGGER_THRESHOLD: i32 = 12;
    /// 去重标记 key。
    pub const TRIGGERED_KEY: &'static str = "zhengdian_triggered";
}

impl Trait for ZhengDianBaoShiTrait {
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 阵亡不触发
        if ctx.get_current_hp(side_idx) <= 0 {
            return;
        }
        // 每场 1 次
        if ctx.get_trait_buff_stacks(side_idx, Self::TRIGGERED_KEY) >= 1 {
            return;
        }
        if ctx.get_cumulative_energy_spent(side_idx) != ctx.battle_rules().param_i32(835, Self::TRIGGER_THRESHOLD) {
            return;
        }

        ctx.set_trait_buff_by_pet_idx(side_idx, ctx.get_current_pet_idx(side_idx), Self::TRIGGERED_KEY, 1);
        ctx.restore_full_hp_and_energy(side_idx);
        ctx.add_log(format!(
            "    [整点报时] 检测到累计消耗能量恰好为 {}，回满能量和生命",
            ctx.battle_rules().param_i32(835, Self::TRIGGER_THRESHOLD)
        ));
    }
}
