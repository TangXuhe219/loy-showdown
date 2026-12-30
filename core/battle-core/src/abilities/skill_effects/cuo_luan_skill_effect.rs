//! 身份锚点（勿以拼音文件名猜技能名）：官方名「错乱」，种子库 skill_uid=72be2784f438e94a。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::team_mark::MarkType;

/// 错乱（D类状态附加）— 应对成功时给防守方施加 3 层星陨印记。
///
/// Dart 语义（counter_post_effect_skill_effects.dart `CuoLuanSkillEffect`）：
/// - 钩子：applyOnCounterSuccess（应对成功时触发，无条件）
/// - 效果：state.applyMark(defenderIdx, MarkType.meteor, 3)（负面印记，存于
///   防守方队伍印记槽）
pub struct CuoLuanSkillEffect;
impl SkillEffect for CuoLuanSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_mark(defender_idx, MarkType::Meteor, ctx.battle_rules().param_i32(52, 3));
        ctx.add_log(format!("    [应对·错乱] 施加 {v0} 层星陨印记",
                v0 = ctx.battle_rules().param_i32(52, 3)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn meteor_stacks(state: &crate::models::battle_state::BattleState, side: usize) -> i32 {
        state.sides[side].stacks_of(MarkType::Meteor)
    }

    #[test]
    fn defender_gains_3_meteor_stacks_on_counter_success() {
        let effect = CuoLuanSkillEffect;
        let mut state = create_test_battle_state();

        // 负例基线：触发前无星陨印记
        assert_eq!(meteor_stacks(&state, 1), 0);

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(meteor_stacks(&state, 1), 3);

        // 再次应对成功 → 累加 6 层
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(meteor_stacks(&state, 1), 6);

        // 负例：攻击方自己不受影响
        assert_eq!(meteor_stacks(&state, 0), 0);
    }
}
