use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 做噩梦：敌方主动换入新精灵时，使其失去 3 能量。
///
/// 实际实现效果：
/// - 触发时机：on_opponent_switch_in（敌方主动换入时）
/// - 不触发场景：首回合初始补调、阵亡换人（引擎硬规则保证）
/// - 效果：敌方新换入精灵 lose_energy(3)，内部 clamp 不低于 0
/// - 瞬时效果，不写入 traitBuffs
pub struct ZuoEMengTrait;

impl ZuoEMengTrait {
    /// 每次扣除的能量。
    pub const LOSE_AMOUNT: i32 = 3;
}

impl Trait for ZuoEMengTrait {
    fn on_opponent_switch_in(&self, ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        _opponent_pet_idx: usize,
    ) {
        // 敌方新上场精灵扣除 3 能量
        let opponent_idx = ctx.opponent_index(my_side_idx);
        ctx.lose_energy(opponent_idx, ctx.battle_rules().param_i32(844, Self::LOSE_AMOUNT));
    }
}
