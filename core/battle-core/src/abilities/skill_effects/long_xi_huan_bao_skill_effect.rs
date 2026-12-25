//! 身份锚点（勿以拼音文件名猜技能名）：官方名「龙息环爆」，种子库 skill_uid=1d596ef47c5f00b8。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 龙息环爆：应对状态后下一技能免蓄力。
pub struct LongXiHuanBaoSkillEffect;
impl SkillEffect for LongXiHuanBaoSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.set_pending_no_charge_next_skill(attacker_idx);
        ctx.add_log("    [应对·龙息环爆] 下次技能无需蓄力".to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn counter_applies_delayed_no_charge() {
        let effect = LongXiHuanBaoSkillEffect;
        let mut state = create_test_battle_state();
        let log_len_before = state.log.len();

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.log.len(), log_len_before + 1);
        assert!(state.sides[0].current_pet().pending_no_charge_next_skill);
        assert!(state.sides[0].current_pet().charging_skill_index.is_none());
        assert!(!state.sides[0].current_pet().next_skill_no_charge);
    }
}
