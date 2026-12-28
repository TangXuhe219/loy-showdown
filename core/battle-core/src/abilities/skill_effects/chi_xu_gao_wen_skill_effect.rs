//! 身份锚点（勿以拼音文件名猜技能名）：官方名「持续高温」，种子库 skill_uid=4e0f3c1a7fef5f2d。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 持续高温（J类特殊）— 应对成功后下次攻击威力翻倍（不限技能，一次性）。
///
/// Dart 语义（counter_special_skill_effects.dart `ChiXuGaoWenSkillEffect`）：
/// - 钩子：applyOnCounterSuccess（应对成功时触发）
/// - 效果：attacker.nextAttackPowerMultiplier = 2.0——下次使用任意攻击技能时
///   威力 ×2（不绑定技能、一次性用完即清除、换人清除）
///
/// 生效通道：[EffectContext::set_next_attack_power_multiplier] 写入
/// `pet.next_attack_power_multiplier = Some(2.0)`；引擎在攻击技能结算前
/// 一次性读取并清除（仅 multiplier > 0 时应用），与 Dart 语义一致。
pub struct ChiXuGaoWenSkillEffect;
impl SkillEffect for ChiXuGaoWenSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 下次攻击威力 ×2（不限技能，一次性——引擎结算前读取并清除）
        ctx.set_next_attack_power_multiplier(attacker_idx, ctx.battle_rules().param_f64(16, 2.0));
        ctx.add_log(format!("    [应对·持续高温] 下次攻击威力 ×{v0}（不限技能，一次性）",
                v0 = ctx.battle_rules().param_f64(16, 2.0)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn counter_success_sets_next_attack_multiplier_once() {
        let effect = ChiXuGaoWenSkillEffect;
        let mut state = create_test_battle_state();

        // 负例基线：应对成功前倍率/固定值两通道均为空
        assert!(state.sides[0].current_pet().next_attack_power_multiplier.is_none());
        assert!(state.sides[0].current_pet().next_attack_power_flat_bonus.is_none());

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        // 写入倍率通道 Some(2.0)；不占用固定值通道（Dart 语义是倍率而非 +N 固定加成）
        assert_eq!(state.sides[0].current_pet().next_attack_power_multiplier, Some(2.0));
        assert!(state.sides[0].current_pet().next_attack_power_flat_bonus.is_none());
    }
}
