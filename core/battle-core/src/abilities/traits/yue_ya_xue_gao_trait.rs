use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::team_mark::MarkType;

/// 月牙雪糕 — 使用攻击技能时，敌方每有 1 层冻结，在攻击前使其获得 1 层星陨印记（官方文本）。
pub struct YueYaXueGaoTrait;

impl Trait for YueYaXueGaoTrait {
    fn on_before_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let freeze = ctx.get_freeze_stacks(defender_idx);
        if freeze <= 0 {
            return;
        }
        ctx.add_mark(defender_idx, MarkType::Meteor, freeze);
        ctx.add_log(format!(
            "    [月牙雪糕] 敌方 {} 层冻结 → 攻击前附加 {} 层星陨印记",
            freeze, freeze
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn adds_meteor_equal_to_freeze() {
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().add_status(crate::models::status_effect::StatusType::Freeze, 3);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            YueYaXueGaoTrait.on_before_skill_damage(&mut ctx, 0, 1, &BattleSkillSpec::default());
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 3);
    }

    #[test]
    fn no_freeze_no_mark() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            YueYaXueGaoTrait.on_before_skill_damage(&mut ctx, 0, 1, &BattleSkillSpec::default());
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 0);
    }
}
