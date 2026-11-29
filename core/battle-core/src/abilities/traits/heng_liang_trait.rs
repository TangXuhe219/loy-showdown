use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 衡量 — 入场时复制敌方的增益；在场时，若敌方获得增益自己也会获得（官方文本）。
pub struct HengLiangTrait;

impl Trait for HengLiangTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let enemy_idx = ctx.opponent_index(side_idx);
        let copied = ctx.copy_positive_buffs(enemy_idx, side_idx);
        if copied > 0 {
            ctx.add_log(format!("    [衡量] 入场复制敌方 {} 条增益", copied));
        }
    }

    fn on_opponent_stat_buff_gained(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        key: &str,
        delta: i32,
    ) {
        let enemy_idx = ctx.opponent_index(my_side_idx);
        if ctx.copy_buff_by_label(enemy_idx, my_side_idx, key, delta) {
            ctx.add_log(format!("    [衡量] 同步敌方获得的增益 {}（+{}）", key, delta));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn copies_enemy_positive_buffs_on_entry() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.apply_buff(1, "attack", 2);
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HengLiangTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        assert_eq!(state.sides[0].current_pet().buffs.values().map(|e| e.stacks).sum::<i32>(), 2);
    }

    #[test]
    fn mirrors_live_positive_gain() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.apply_buff(1, "attack", 2);
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HengLiangTrait.on_opponent_stat_buff_gained(&mut ctx, 0, "Attack", 1);
        }
        assert_eq!(state.sides[0].current_pet().buffs.values().map(|e| e.stacks).sum::<i32>(), 1);
    }
}
