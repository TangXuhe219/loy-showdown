//! 身份锚点（勿以拼音文件名猜技能名）：官方名「惊吓盒子」，种子库 skill_uid=445f082c99db4af8。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 惊吓盒子 — 应对成功时防守方能量 -6（不低于 0）。
///
/// Dart 语义（counter_special_skill_effects.dart `JingXiaHeZiSkillEffect`）：
/// - 钩子：applyOnCounterSuccess（应对成功时触发）
/// - 效果：defender.loseEnergy(6)（[loseEnergy] 自动下限钳制到 0）
pub struct JingXiaHeZiSkillEffect;
impl SkillEffect for JingXiaHeZiSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.lose_energy(defender_idx, ctx.battle_rules().param_i32(152, 6));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn defender_loses_6_energy_clamped_at_zero() {
        let effect = JingXiaHeZiSkillEffect;
        let mut state = create_test_battle_state();
        assert_eq!(state.sides[1].current_pet().energy, 10);

        // 能量 10 → 4
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[1].current_pet().energy, 4);

        // 能量 3（< 6）→ 钳制到 0
        state.sides[1].current_pet_mut().energy = 3;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[1].current_pet().energy, 0);
    }

    #[test]
    fn attacker_energy_untouched() {
        let effect = JingXiaHeZiSkillEffect;
        // 负例：攻击方能量不受影响
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[0].current_pet().energy, 10);
        assert_eq!(state.sides[1].current_pet().energy, 4);
    }
}
