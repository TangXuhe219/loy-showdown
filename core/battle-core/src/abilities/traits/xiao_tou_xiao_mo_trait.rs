use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 小偷小摸 — 入场时偷取敌方场上精灵 2 能量（官方文本）。
///
/// `on_switch_in` 触发时 `current_idx` 已切到新精灵，`gain_energy` 作用于自身、
/// `lose_energy` 作用于敌方当前精灵；实际偷取量按敌方剩余能量截断。
pub struct XiaoTouXiaoMoTrait;

impl XiaoTouXiaoMoTrait {
    /// 每次偷取的能量值。
    pub const STEAL_AMOUNT: i32 = 2;
}

impl Trait for XiaoTouXiaoMoTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let opponent_idx = ctx.opponent_index(side_idx);
        if ctx.get_current_hp(opponent_idx) <= 0 {
            return;
        }
        let before = ctx.get_energy(opponent_idx);
        ctx.lose_energy(opponent_idx, ctx.battle_rules().param_i32(825, Self::STEAL_AMOUNT));
        let stolen = before - ctx.get_energy(opponent_idx);
        if stolen <= 0 {
            return;
        }
        ctx.gain_energy(side_idx, stolen);
        ctx.add_log(format!("    [小偷小摸] 偷取敌方 {} 能量", stolen));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn steals_two_energy_on_entry() {
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().energy = 5;
        state.sides[0].current_pet_mut().energy = 0;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            XiaoTouXiaoMoTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        assert_eq!(state.sides[1].current_pet().energy, 3);
        assert_eq!(state.sides[0].current_pet().energy, 2);
    }

    #[test]
    fn steals_only_available_energy() {
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().energy = 1;
        state.sides[0].current_pet_mut().energy = 0;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            XiaoTouXiaoMoTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        assert_eq!(state.sides[1].current_pet().energy, 0);
        assert_eq!(state.sides[0].current_pet().energy, 1);
    }
}
