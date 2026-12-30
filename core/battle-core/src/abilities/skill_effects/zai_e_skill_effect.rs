//! 身份锚点（勿以拼音文件名猜技能名）：官方名「灾厄」，种子库 skill_uid=cfde1905f2c8a061。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;

/// 灾厄（J类特殊）— 应对成功时 +120 固定威力（改目标效果待实现，占位日志）。
///
/// Dart 语义（counter_special_skill_effects.dart `ZaiESkillEffect`）：
/// - getCounterSuccessFixedPowerBonus：应对成功时 +120 固定威力（无条件）
/// - applyOnCounterSuccess：占位日志（Dart 端"改目标"亦未实现：
///   需要引擎在应对成功时支持技能目标切换，TODO 保留，按 Dart 现状对齐）
pub struct ZaiESkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZaiESkillEffect);
impl SkillEffect for ZaiESkillEffect {
    crate::balance::bind_handler!();
    fn get_counter_success_fixed_power_bonus(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        self.bound_rules().param_i32(433, 120)
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // TODO（改目标）：Dart 端未实现目标切换逻辑，此处按 Dart 现状仅记录日志。
        ctx.add_log("    [应对·灾厄] 改为攻击敌方，威力+120".to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;

    #[test]
    fn counter_success_fixed_power_bonus_is_120() {
        let effect = ZaiESkillEffect;
        let state = crate::test_helpers::test_helpers::create_test_battle_state();
        let skill = BattleSkillSpec::default();
        assert_eq!(
            effect.get_counter_success_fixed_power_bonus(&state, 0, &skill),
            120
        );
        assert_eq!(
            effect.get_counter_success_fixed_power_bonus(&state, 1, &skill),
            120
        );
        // 负例：非应对通道（get_conditional_fixed_power_bonus）不受影响，保持 0
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&state, 0, &skill),
            0
        );
    }

    #[test]
    fn apply_on_counter_success_only_logs() {
        let effect = ZaiESkillEffect;
        let mut state = crate::test_helpers::test_helpers::create_test_battle_state();
        let log_len_before = state.log.len();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(
                &mut ctx,
                0,
                1,
                &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        // 仅追加日志，无状态变化（防守方 HP/能量不变）
        assert_eq!(state.log.len(), log_len_before + 1);
        assert_eq!(state.sides[1].current_pet().current_hp, 100);
        assert_eq!(state.sides[1].current_pet().energy, 10);
    }
}
