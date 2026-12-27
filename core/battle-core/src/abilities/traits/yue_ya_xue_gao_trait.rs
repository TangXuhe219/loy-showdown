use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::team_mark::MarkType;

/// 月牙雪糕 — 使用攻击技能时，敌方每有 1 层冻结，使其获得 1 层星陨印记。
///
/// 实测时序（144236 T21 天体吸积）：本次攻击的威力按**附加星陨前**的印记层数结算
/// （敌方 12 层星陨 + 2 层冻结 → 天体吸积固定威力 +240=12×20，而非 14×20），
/// 附加的 2 层星陨在本次伤害之后入账。因此改挂 `on_after_skill_damage`（攻击技能
/// 结算后），而非伤害前钩子；日志「攻击前附加」仅保留官方描述口径。
pub struct YueYaXueGaoTrait;

impl YueYaXueGaoTrait {
    fn apply_meteor_from_freeze(ctx: &mut dyn EffectContext, defender_idx: usize) {
        let freeze = ctx.get_freeze_stacks(defender_idx);
        if freeze <= 0 {
            return;
        }
        ctx.add_mark(defender_idx, MarkType::Meteor, freeze);
        ctx.add_log(format!(
            "    [月牙雪糕] 敌方 {} 层冻结 → 攻击后附加 {} 层星陨印记",
            freeze, freeze
        ));
    }
}

impl Trait for YueYaXueGaoTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if !skill.is_attack() {
            return;
        }
        Self::apply_meteor_from_freeze(ctx, defender_idx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn attack_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            category: "physical".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn adds_meteor_equal_to_freeze() {
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().add_status(crate::models::status_effect::StatusType::Freeze, 3);
        let skill = attack_skill();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            YueYaXueGaoTrait.on_after_skill_damage(&mut ctx, 0, 1, &skill, 1.0, 0, false, 0);
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 3);
    }

    #[test]
    fn no_freeze_no_mark() {
        let mut state = create_test_battle_state();
        let skill = attack_skill();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            YueYaXueGaoTrait.on_after_skill_damage(&mut ctx, 0, 1, &skill, 1.0, 0, false, 0);
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 0);
    }
}
