//! 身份锚点（勿以拼音文件名猜特性名）：官方名「大捞一笔」，种子库 trait_uid=ec1f507ccf24e03c。
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 大捞一??主动换人入场时偷取敌方场上精?3 能量?///
/// ?小偷小摸"逻辑完全一致，仅偷取量不同? vs 2?
pub struct DaLaoYiBiTrait;

impl DaLaoYiBiTrait {
    /// 每次偷取的能量?
    pub const STEAL_AMOUNT: i32 = 3;
}

impl Trait for DaLaoYiBiTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        entry_type: EntryType,
    ) {
        // 仅在主动换人阶段触发
        if entry_type != EntryType::Active {
            return;
        }

        let opponent_idx = ctx.opponent_index(side_idx);
        let opponent_energy = ctx.get_energy(opponent_idx);

        // 1. 偷取敌方当前场上精灵能量（不低于 0）
        let actual_stolen = opponent_energy.min(ctx.battle_rules().param_i32(490, Self::STEAL_AMOUNT));
        if actual_stolen > 0 {
            ctx.lose_energy(opponent_idx, actual_stolen);
        }

        // 2. 自身能量 +actual_stolen（上限 energy_cap）
        let self_energy = ctx.get_energy(side_idx);
        let target = self_energy + actual_stolen;
        let energy_cap = ctx.battle_rules().param_i32(510, 10); // 默认能量上限
        let clamped = target.min(energy_cap);
        let gained = clamped - self_energy;
        if gained > 0 {
            ctx.gain_energy(side_idx, gained);
        }
    }
}
