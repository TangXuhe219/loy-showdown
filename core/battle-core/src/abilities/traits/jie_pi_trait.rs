use crate::abilities::r#trait::Trait;
use crate::abilities::rule_capability::RuleCapability;
use crate::engine::effect_context::EffectContext;

/// 洁癖 — 离场后，自己的增益和减益会被更换入场的精灵继承（官方文本）。
pub struct JiePiTrait;

impl Trait for JiePiTrait {
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::BuffTransfer {
            trigger: "on_switch_out".to_string(),
            mode: "replacement_inherits".to_string(),
        }]
    }

    fn on_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        old_idx: usize,
        new_idx: usize,
    ) {
        if old_idx == new_idx {
            return;
        }
        let count = ctx.transfer_buffs(side_idx, old_idx, side_idx, new_idx);
        if count > 0 {
            ctx.add_log(format!(
                "    [洁癖] {} 条增益/减益由换入精灵继承",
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
    fn transfers_buffs_to_incoming_pet() {
        let mut state = create_test_battle_state();
        let mut bench = state.sides[0].current_pet().clone();
        bench.instance_id = 99;
        state.sides[0].pets.push(bench);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.apply_buff(0, "attack", 2);
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            JiePiTrait.on_switch_out(&mut ctx, 0, 0, 1);
        }
        let transferred: i32 = state.sides[0].pets[1]
            .buffs
            .values()
            .map(|e| e.stacks)
            .sum();
        assert_eq!(transferred, 2);
    }
}
