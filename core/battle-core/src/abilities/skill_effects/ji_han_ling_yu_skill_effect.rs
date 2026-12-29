//! 身份锚点（勿以拼音文件名猜技能名）：官方名「极寒领域」，种子库 skill_uid=fbae60b99927ff0b。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;

/// 极寒领域（D类状态附加）— 应对成功时翻倍防守方已有冻结层数。
///
/// Dart 语义（counter_post_effect_skill_effects.dart `JiHanLingYuSkillEffect`）：
/// - 钩子：applyOnCounterSuccess（应对成功时触发）
/// - 效果：防守方当前冻结层数 N > 0 时额外施加 N 层（N → 2N）；
///   无冻结层数时不操作（"应对翻倍"字面语义，非固定层数施加）
/// - 极寒领域本身不施加冻结（无基础冻结层数）
pub struct JiHanLingYuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JiHanLingYuSkillEffect);
impl SkillEffect for JiHanLingYuSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(&self, state: &crate::models::battle_state::BattleState,
        side: usize, _: &BattleSkillSpec) -> i32 {
        if state.sides[state.opponent_index(side)].current_pet().status_stacks(StatusType::Freeze) > 0 { self.bound_rules().param_i32(132, 60) } else { 0 }
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let current_freeze = ctx.get_freeze_stacks(defender_idx);
        if current_freeze > 0 {
            // 翻倍：额外施加当前层数（N → 2N）
            ctx.add_status(defender_idx, StatusType::Freeze, current_freeze);
            ctx.add_log(format!(
                "    [应对·极寒领域] 冻结层数翻倍：{current_freeze} → {}",
                current_freeze * ctx.battle_rules().param_i32(630, 2)
            ));
        } else {
            ctx.add_log("    [应对·极寒领域] 敌方无冻结层数，无效果".to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::status_effect::StatusEffect;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn freeze_stacks(state: &crate::models::battle_state::BattleState, side: usize) -> i32 {
        state.sides[side]
            .current_pet()
            .status_effects
            .iter()
            .find(|s| s.r#type == StatusType::Freeze)
            .map(|s| s.stacks)
            .unwrap_or(0)
    }

    #[test]
    fn doubles_existing_freeze_stacks() {
        let effect = JiHanLingYuSkillEffect;
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Freeze,
            stacks: 2,
            parasited_by: None,
        });

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(freeze_stacks(&state, 1), 4);
    }

    #[test]
    fn no_op_without_existing_freeze() {
        let effect = JiHanLingYuSkillEffect;
        // 负例：防守方无冻结层数 → 不施加（保持 0）
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(freeze_stacks(&state, 1), 0);

        // 攻击方自己有冻结不影响防守方判定
        let mut own_state = create_test_battle_state();
        own_state.sides[0].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Freeze,
            stacks: 3,
            parasited_by: None,
        });
        {
            let mut ctx = EngineContext::new(&mut own_state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(freeze_stacks(&own_state, 1), 0);
    }
}
