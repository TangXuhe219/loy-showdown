//! 身份锚点（勿以拼音文件名猜特性名）：官方名「守望者」，种子库 trait_uid=64a3a4d408d46360。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::counter_type::CounterType;

/// 守望者 — 自己防御应对成功时，敌方获得萌化（官方文本）。
pub struct ShouWangZheTrait;

impl Trait for ShouWangZheTrait {
    fn on_counter_success(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        if ctx.get_last_counter_type() != Some(CounterType::DefenseVsAttack) {
            return;
        }
        let opponent_idx = ctx.opponent_index(side_idx);
        if ctx.get_current_hp(opponent_idx) <= 0 {
            return;
        }
        ctx.add_moe_stacks(opponent_idx, ctx.battle_rules().param_i32(286, 1));
        ctx.add_log(format!("    [守望者] 防御应对成功，敌方获得 {v0} 层萌化",
                v0 = ctx.battle_rules().param_i32(286, 1)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn grants_moe_on_defense_counter() {
        let mut state = create_test_battle_state();
        // 测试精灵无退化链（moe_cap=0），借「无忧无虑」规则放开萌化上限以验证施加通道。
        state.sides[1].current_pet_mut().spec.trait_name = Some("无忧无虑".to_string());
        state.phase_context.last_counter_type = Some(CounterType::DefenseVsAttack);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ShouWangZheTrait.on_counter_success(&mut ctx, 0);
        }
        assert_eq!(state.sides[1].current_pet().moe_stacks, 1);
    }

    #[test]
    fn ignores_non_defense_counter() {
        let mut state = create_test_battle_state();
        state.phase_context.last_counter_type = Some(CounterType::AttackVsStatus);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ShouWangZheTrait.on_counter_success(&mut ctx, 0);
        }
        assert_eq!(state.sides[1].current_pet().moe_stacks, 0);
    }
}
