//! 身份锚点（勿以拼音文件名猜技能名）：官方名「羽刃」，种子库 skill_uid=ebd9432f96487da6。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 羽刃（J类特殊）— 应对成功时紧急脱离。
///
/// Dart 语义（counter_special_skill_effects.dart `YuRenSkillEffect`）：
/// - 钩子：applyOnCounterSuccess（应对成功时触发）
/// - 效果：设置攻击方 pendingSwitchOut = true +
///   pendingSwitchOutIsEmergency = true（引擎步骤9 检测并执行紧急脱离，
///   随机选择替换精灵，不暂停等待玩家选择）
///
/// 模型差异标注：Dart 额外设置 pendingSwitchOutIsEmergency（随机替换不暂停）；
/// Rust [EffectContext] 仅有 [EffectContext::set_switch_out] 通道，且 Rust 引擎
/// consume_pending_switch_out 不消费 emergency 标志（改由 engine.faint_handler.
/// auto_switch 决定自动选择/暂停等待玩家），故仅写 pending_switch_out——
/// 为 Rust 引擎可支持的完整等价行为。禁足/刚上场/无替补守卫由引擎统一处理。
pub struct YuRenSkillEffect;
impl SkillEffect for YuRenSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 紧急脱离：引擎在技能结算后立即检测 pending_switch_out 并执行换人
        ctx.set_switch_out(attacker_idx);
        ctx.add_log(format!("    [应对·{}] 紧急脱离", skill.name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn attacker_pending_switch_out_set_on_counter_success() {
        let effect = YuRenSkillEffect;
        let mut state = create_test_battle_state();

        // 负例基线：触发前无脱离标记
        assert!(!state.sides[0].current_pet().pending_switch_out);

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert!(state.sides[0].current_pet().pending_switch_out);
        // 防守方不受影响
        assert!(!state.sides[1].current_pet().pending_switch_out);
    }

    #[test]
    fn defender_side_counter_sets_its_own_switch_out() {
        let effect = YuRenSkillEffect;
        // 负例：羽刃方（side 1）应对成功时只标记自己，不标记对方
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 1, 0);
            effect.apply_on_counter_success(&mut ctx, 1, 0, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert!(state.sides[1].current_pet().pending_switch_out);
        assert!(!state.sides[0].current_pet().pending_switch_out);
    }
}
