use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

/// 灵魂灼伤 — 冰系技能使敌方获得 4 层灼烧，火系技能使敌方获得 2 层冻结（官方文本）。
pub struct LingHunZhuoShangTrait;

impl LingHunZhuoShangTrait {
    pub const BURN_ON_ICE: i32 = 4;
    pub const FREEZE_ON_FIRE: i32 = 2;
}

impl Trait for LingHunZhuoShangTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 目标已阵亡：不施加状态，避免波及强制换上的精灵。
        if defender_defeated {
            return;
        }
        let (status_type, stacks) = match skill.r#type.as_str() {
            "ice" => (StatusType::Burn, ctx.battle_rules().param_i32(542, Self::BURN_ON_ICE)),
            "fire" => (StatusType::Freeze, ctx.battle_rules().param_i32(543, Self::FREEZE_ON_FIRE)),
            _ => return,
        };
        ctx.add_status(defender_idx, status_type, stacks);
        ctx.add_log(format!(
            "    [灵魂灼伤] {} 系技能 → 敌方获得 {} 层 {}",
            skill.r#type,
            stacks,
            match status_type {
                StatusType::Burn => "灼烧",
                StatusType::Freeze => "冻结",
                _ => "状态",
            }
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn skill(element: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: "测试".to_string(),
            r#type: element.to_string(),
            category: "magical".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn ice_skill_applies_four_burn() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            LingHunZhuoShangTrait.on_after_skill_damage(&mut ctx, 0, 1, &skill("ice"), 1.0, 2, false, 10);
        }
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Burn), 4);
    }

    #[test]
    fn fire_skill_applies_two_freeze() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            LingHunZhuoShangTrait.on_after_skill_damage(&mut ctx, 0, 1, &skill("fire"), 1.0, 2, false, 10);
        }
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Freeze), 2);
    }

    #[test]
    fn defeated_defender_skips_status() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            LingHunZhuoShangTrait.on_after_skill_damage(&mut ctx, 0, 1, &skill("ice"), 1.0, 2, true, 10);
        }
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Burn), 0);
    }
}
