//! 身份锚点（勿以拼音文件名猜技能名）：官方名「地陷」，种子库 skill_uid=b1405b0c4acec62f。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 地陷（多效果叠加）— 应对成功时威力翻倍 + 自己物防 +70%（+7 层，两次叠加共 +140%）。
///
/// Dart 语义（counter_post_effect_skill_effects.dart `DiXianSkillEffect`，
/// 2026-07-17 修订：正常释放也获得物防+70%）：
/// - getCounterSuccessPowerPercentDelta：应对成功时 +1.0（威力翻倍，
///   继承自 CounterPowerPercentSkillEffect(1.0)）
/// - applyAfterDamage：正常释放后自己 +7 层物防（每层 +10%），不论是否应对成功
///   都触发（引擎 6.5 段：双方存活即调用）
/// - applyOnCounterSuccess：应对成功后**额外** +7 层物防，与 6.5 独立累加
///   （应对成功时共 +14 层 = +140%）
/// - 引擎调用顺序：6.5 applyAfterDamage → 6.6 applyOnCounterSuccess（仅应对成功）
pub struct DiXianSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DiXianSkillEffect);
impl SkillEffect for DiXianSkillEffect {
    crate::balance::bind_handler!();
    fn get_counter_success_power_percent_delta(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        self.bound_rules().param_f64(170, 1.0) // 威力翻倍
    }

    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 正常释放后触发：自己 +7 层物防（+70%），不论是否应对成功
        ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(56, 7));
        ctx.add_log(format!("    [地陷] 自己物防 +{v0}%",
                v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(56, 7))));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 应对成功后额外触发：自己再 +7 层物防（共 +14 层 = +140%）
        ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(57, 7));
        ctx.add_log(format!("    [应对·地陷] 额外物防 +{v0}%（共 {v1}%）",
                v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(57, 7)),
                v1 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(56, 7) + ctx.battle_rules().param_i32(57, 7))));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::buff::BuffPolarity;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn defense_stacks(state: &crate::models::battle_state::BattleState, side: usize) -> i32 {
        state.sides[side]
            .current_pet()
            .buffs
            .values()
            .filter(|e| e.polarity == BuffPolarity::Positive)
            .map(|e| e.stacks)
            .sum()
    }

    #[test]
    fn counter_success_power_percent_is_doubled() {
        let effect = DiXianSkillEffect;
        let state = create_test_battle_state();
        assert_eq!(
            effect.get_counter_success_power_percent_delta(&state, 0, &BattleSkillSpec::default()),
            1.0
        );
    }

    #[test]
    fn after_damage_gives_self_7_defense_stacks() {
        let effect = DiXianSkillEffect;
        let mut state = create_test_battle_state();

        // 负例基线：触发前无物防增益
        assert_eq!(defense_stacks(&state, 0), 0);

        // 正常释放（6.5）：自己 +7 层物防
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(defense_stacks(&state, 0), 7);

        // 负例：防守方不受影响
        assert_eq!(defense_stacks(&state, 1), 0);
    }

    #[test]
    fn counter_success_adds_another_7_stacks_total_14() {
        let effect = DiXianSkillEffect;
        let mut state = create_test_battle_state();

        // 应对成功时 6.5 与 6.6 都触发：+7 +7 = +14 层
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(defense_stacks(&state, 0), 14);
    }
}
