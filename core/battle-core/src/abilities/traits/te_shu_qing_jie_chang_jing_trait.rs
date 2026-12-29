use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::{mark_type_str, EffectContext};

/// 特殊清洁场景 — 回合结束时偷取敌方 1 层印记（转移 1 层到己方）。
///
/// 种子库文本：「回合结束时偷取敌方1层印记。」
///
/// 实际实现效果（2026-10-17 补实，CORR-BATTLE-022；此前为空壳桩——注释称
/// 「引擎 AbilityHooks 执行」，实际全仓无该实现）：
/// - 回合末枚举敌方现有印记（主槽+extras 合并），**确定性随机**选一种类型
///   （CORR-BATTLE-001 伪随机种子；salt 混入侧别以区分同回合双侧各一次抽取）；
/// - 敌方该类型 -1 层（reduce_mark，发 MarkConsumed），己方 +1 层（add_mark
///   走集中化施加漏斗——吟游之弦在场自动走共存模式，否则同极**替换**主印记，
///   即用户 2026-10-17 所述「偷棘刺顶掉自己毒印记」打法的机制缘由）；
/// - 敌方无印记时不操作。
pub struct TeShuQingJieChangJingTrait;

impl TeShuQingJieChangJingTrait {
    /// 每回合偷取的印记层数。
    pub const STACKS_TO_STEAL: i32 = 1;
}

impl Trait for TeShuQingJieChangJingTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let opp = ctx.opponent_index(side_idx);
        let enemy_marks = ctx.marks_on(opp);
        if enemy_marks.is_empty() {
            return;
        }
        // 确定性随机（CORR-BATTLE-001）：同回合多抽取须把变化量混入 salt → 侧别
        let seed = ctx.pseudo_seed(0x5154_5F53_5445_414C ^ side_idx as u64);
        let (mark_type, _) = enemy_marks[(seed as usize) % enemy_marks.len()];
        ctx.reduce_mark(opp, mark_type, ctx.battle_rules().param_i32(815, Self::STACKS_TO_STEAL));
        ctx.add_mark(side_idx, mark_type, ctx.battle_rules().param_i32(815, Self::STACKS_TO_STEAL));
        if let Some(name) = ctx.get_current_pet_name(side_idx) {
            ctx.add_log(format!(
                "    [特殊清洁场景] {name} 偷取敌方 {}印记 {} 层",
                mark_type_str(mark_type),
                ctx.battle_rules().param_i32(815, Self::STACKS_TO_STEAL)
            ));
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
    fn steal_one_stack_from_enemy() {
        let mut state = create_test_battle_state();
        state.sides[1].add_mark(MarkType::Thorn, 3);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            TeShuQingJieChangJingTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Thorn), 2, "敌方 -1 层");
        assert_eq!(state.sides[0].stacks_of(MarkType::Thorn), 1, "己方 +1 层");
    }

    /// 用户 2026-10-17 口径机制缘由：偷棘刺顶掉自己毒印记（同极替换）。
    #[test]
    fn stolen_mark_replaces_same_polarity_mark() {
        let mut state = create_test_battle_state();
        state.sides[0].add_mark(MarkType::Poison, 2); // 己方负面：中毒
        state.sides[1].add_mark(MarkType::Thorn, 3); // 敌方负面：棘刺
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            TeShuQingJieChangJingTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].stacks_of(MarkType::Poison), 0, "毒印记被顶掉");
        assert_eq!(state.sides[0].stacks_of(MarkType::Thorn), 1, "偷来的棘刺 1 层");
        assert_eq!(state.sides[1].stacks_of(MarkType::Thorn), 2);
    }

    #[test]
    fn multi_type_enemy_steals_exactly_one_type_one_stack() {
        let mut state = create_test_battle_state();
        // 常规模式同极只能一种：正面 Wet + 负面 Meteor 各占一槽
        state.sides[1].add_mark(MarkType::Wet, 3);
        state.sides[1].add_mark(MarkType::Meteor, 2);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            TeShuQingJieChangJingTrait.on_turn_end(&mut ctx, 0);
        }
        let total_enemy =
            state.sides[1].stacks_of(MarkType::Wet) + state.sides[1].stacks_of(MarkType::Meteor);
        let total_self =
            state.sides[0].stacks_of(MarkType::Wet) + state.sides[0].stacks_of(MarkType::Meteor);
        assert_eq!(total_enemy, 4, "敌方合计只减 1 层");
        assert_eq!(total_self, 1, "己方合计只得 1 层（只偷一种类型）");
    }

    #[test]
    fn no_enemy_marks_is_no_op() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            TeShuQingJieChangJingTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(
            state.sides[0].stacks_of(MarkType::Wet) + state.sides[0].stacks_of(MarkType::Meteor),
            0
        );
    }
}
