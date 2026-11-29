use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 孤傲 — 敌方精灵离场后，其增益和减益会被更换入场的精灵继承（官方文本）。
pub struct GuAoTrait;

impl Trait for GuAoTrait {
    fn on_opponent_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        opponent_side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        if old_pet_idx == new_pet_idx {
            return;
        }
        let count = ctx.transfer_buffs(
            opponent_side_idx,
            old_pet_idx,
            opponent_side_idx,
            new_pet_idx,
        );
        if count > 0 {
            ctx.add_log(format!(
                "    [孤傲] 敌方 {} 条增益/减益由换入精灵继承",
                count
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn transfers_enemy_buffs_to_enemy_incoming_pet() {
        let mut state = create_test_battle_state();
        let mut bench = state.sides[1].current_pet().clone();
        bench.instance_id = 99;
        state.sides[1].pets.push(bench);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.apply_buff(1, "defense", 3);
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            GuAoTrait.on_opponent_switch_out(&mut ctx, 1, 0, 1);
        }
        let transferred: i32 = state.sides[1].pets[1]
            .buffs
            .values()
            .map(|e| e.stacks)
            .sum();
        assert_eq!(transferred, 3);
    }
}
