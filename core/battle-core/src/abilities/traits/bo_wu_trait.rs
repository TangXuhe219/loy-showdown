use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 博物 — 在场时，识破精灵的变化效果，解除其伪装（官方文本）。
///
/// 引擎 `PetBattleState::is_disguised` 目前无写入方（Dart 参考端同样无 setter），
/// 本实现按文本在入场/敌方换入时清除该标记；未来接入伪装机制后自动生效。
pub struct BoWuTrait;

impl BoWuTrait {
    fn clear_enemy_disguise(ctx: &mut dyn EffectContext, side_idx: usize) {
        let enemy_idx = ctx.opponent_index(side_idx);
        let enemy_pet_idx = ctx.get_current_pet_idx(enemy_idx);
        ctx.set_pet_disguised(enemy_idx, enemy_pet_idx, false);
        ctx.add_log("    [博物] 识破敌方变化效果，解除伪装".to_string());
    }
}

impl Trait for BoWuTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        Self::clear_enemy_disguise(ctx, side_idx);
    }

    fn on_opponent_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        opponent_pet_idx: usize,
    ) {
        let opponent_side = ctx.opponent_index(my_side_idx);
        ctx.set_pet_disguised(opponent_side, opponent_pet_idx, false);
        ctx.add_log("    [博物] 识破敌方换入精灵的伪装".to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn clears_enemy_disguise_on_entry() {
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().is_disguised = true;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            BoWuTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        assert!(!state.sides[1].current_pet().is_disguised);
    }

    #[test]
    fn clears_incoming_enemy_disguise() {
        let mut state = create_test_battle_state();
        let mut bench = state.sides[1].current_pet().clone();
        bench.instance_id = 99;
        bench.is_disguised = true;
        state.sides[1].pets.push(bench);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            BoWuTrait.on_opponent_switch_in(&mut ctx, 0, 1);
        }
        assert!(!state.sides[1].pets[1].is_disguised);
    }
}
