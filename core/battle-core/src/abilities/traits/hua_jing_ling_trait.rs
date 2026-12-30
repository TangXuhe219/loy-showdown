//! 身份锚点（勿以拼音文件名猜特性名）：官方名「花精灵」，种子库 trait_uid=ef84f354464b9439。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 花精灵 — 回合结束时，己方队伍获得 1 次随机奉献（官方文本）。
pub struct HuaJingLingTrait;

impl Trait for HuaJingLingTrait {
    /// ADR-404 D：奉献相关（回合结束 ⇒ 1 次随机奉献）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        ctx.grant_random_devotion(side_idx, ctx.battle_rules().param_i32(119, 1));
        ctx.add_log(format!("    [花精灵] 己方队伍获得 {v0} 次随机奉献",
                v0 = ctx.battle_rules().param_i32(119, 1)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn grants_one_random_devotion_at_turn_end() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HuaJingLingTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].devotions.values().sum::<i32>(), 1);
    }
}
