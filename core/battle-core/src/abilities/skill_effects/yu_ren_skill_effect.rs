//! 身份锚点（勿以拼音文件名猜技能名）：官方名「羽刃」，种子库 skill_uid=ebd9432f96487da6。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 羽刃：敌方先完成本回合行动，再于回合末紧急脱离。
pub struct YuRenSkillEffect;
impl SkillEffect for YuRenSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_trait_buff(defender_idx, "羽刃_回合末脱离", 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn schedule_enemy_switch_on_counter_success() {
        let effect = YuRenSkillEffect;
        let mut state = create_test_battle_state();

        // 负例基线：触发前无脱离标记
        assert!(!state.sides[0].current_pet().pending_switch_out);

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[1].current_pet().trait_buffs.get("羽刃_回合末脱离"), Some(&1));
        assert!(!state.sides[0].current_pet().pending_switch_out);
        // 防守方不受影响
        assert!(!state.sides[1].current_pet().pending_switch_out);
    }

    #[test]
    fn schedule_switch_with_reversed_sides() {
        let effect = YuRenSkillEffect;
        // 负例：羽刃方（side 1）应对成功时只标记对方，不标记自己
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 1, 0);
            effect.apply_on_counter_success(&mut ctx, 1, 0, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[0].current_pet().trait_buffs.get("羽刃_回合末脱离"), Some(&1));
        assert!(!state.sides[1].current_pet().pending_switch_out);
        assert!(!state.sides[0].current_pet().pending_switch_out);
    }
}
