use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 扫拖一体 — 回合结束时驱散敌方 1 层印记，且驱散后己方队伍获得 1 次随机奉献（官方文本）。
pub struct SaTuoYiTiTrait;

impl Trait for SaTuoYiTiTrait {
    /// ADR-404 D：奉献相关（驱散印记后 ⇒ 1 次随机奉献）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let enemy_idx = ctx.opponent_index(side_idx);
        let marks = ctx.marks_on(enemy_idx);
        if marks.is_empty() {
            return;
        }
        // 确定性随机选一种印记类型（CORR-BATTLE-001；salt 混侧别防同回合双侧同抽）
        let seed = ctx.pseudo_seed(0x5341_544F_4F_u64 ^ side_idx as u64);
        let (mark_type, _) = marks[(seed as usize) % marks.len()];
        let before = ctx.get_mark_stacks(enemy_idx, mark_type);
        ctx.reduce_mark(enemy_idx, mark_type, ctx.battle_rules().param_i32(266, 1));
        let after = ctx.get_mark_stacks(enemy_idx, mark_type);
        if after < before {
            ctx.grant_random_devotion(side_idx, ctx.battle_rules().param_i32(265, 1));
            ctx.add_log(format!("    [扫拖一体] 驱散敌方 {v0} 层{}，己方获得 {v1} 次随机奉献",
                crate::engine::effect_context::mark_type_str(mark_type),
                v0 = ctx.battle_rules().param_i32(266, 1),
                v1 = ctx.battle_rules().param_i32(265, 1)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::team_mark::MarkType;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn dispels_one_mark_and_grants_devotion() {
        let mut state = create_test_battle_state();
        state.sides[1].add_mark(MarkType::Thorn, 3);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            SaTuoYiTiTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Thorn), 2);
        assert_eq!(state.sides[0].devotions.values().sum::<i32>(), 1);
    }

    #[test]
    fn no_enemy_mark_noop() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            SaTuoYiTiTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].devotions.values().sum::<i32>(), 0);
    }
}
