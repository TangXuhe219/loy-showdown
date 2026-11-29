use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::team_mark::MarkType;

/// 穹顶之下 — 使用攻击技能时，敌方所有印记变为星陨（官方文本）。
///
/// 与「与星星同行」同型：在攻击前把敌方全部印记（含既有星陨）合并为
/// 单个星陨印记，总层数不变。
pub struct QiongDingZhiXiaTrait;

impl Trait for QiongDingZhiXiaTrait {
    fn on_before_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let marks = ctx.marks_on(defender_idx);
        let total: i32 = marks.iter().map(|(_, stacks)| *stacks).sum();
        if total <= 0 {
            return;
        }
        let cleared = ctx.clear_all_marks(defender_idx);
        ctx.add_mark(defender_idx, MarkType::Meteor, total);
        ctx.add_log(format!(
            "    [穹顶之下] 敌方 {} 层印记（清除 {}）转为星陨印记 {} 层",
            total, cleared, total
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn converts_all_marks_to_meteor() {
        let mut state = create_test_battle_state();
        state.sides[1].add_mark(MarkType::Wet, 2);
        state.sides[1].add_mark(MarkType::Thorn, 3);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            QiongDingZhiXiaTrait.on_before_skill_damage(&mut ctx, 0, 1, &BattleSkillSpec::default());
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 5);
        assert_eq!(state.sides[1].stacks_of(MarkType::Wet), 0);
        assert_eq!(state.sides[1].stacks_of(MarkType::Thorn), 0);
    }

    #[test]
    fn no_marks_noop() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            QiongDingZhiXiaTrait.on_before_skill_damage(&mut ctx, 0, 1, &BattleSkillSpec::default());
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 0);
    }
}
