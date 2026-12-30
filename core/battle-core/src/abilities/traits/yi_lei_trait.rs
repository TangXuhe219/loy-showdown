use crate::abilities::r#trait::{SkillChoiceGrant, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::skill_choice::SkillChoice;

/// 异类 — 携带的翼系攻击技能获得选择：能耗 +1，攻击时吸血 100%（官方文本，1.112.0.179 / 2026.10 公告：50%→100%，DBT-ENGINE-055）。
pub struct YiLeiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YiLeiTrait);

impl YiLeiTrait {
    pub const LIFE_STEAL_RATIO: f64 = 1.0;
}

impl Trait for YiLeiTrait {
    crate::balance::bind_handler!();
    fn get_granted_skill_choice(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<SkillChoiceGrant> {
        if skill.r#type != "flying" || !skill.is_attack() {
            return None;
        }
        Some(SkillChoiceGrant {
            light_description: "翼系攻击技能原本效果".to_string(),
            dark_description: format!("能耗+{}，攻击时吸血{}%",
                self.bound_rules().param_i32(722, 1),
                (self.bound_rules().param_f64(229, Self::LIFE_STEAL_RATIO) * 100.0).round()),
            replaces_original_status_effect: false,
            dark_cost_delta: self.bound_rules().param_i32(722, 1),
        })
    }

    fn apply_granted_choice_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        result: &crate::models::damage_result::DamageResult,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Dark || skill.r#type != "flying" || !skill.is_attack() {
            return;
        }
        let heal = (result.actual_damage as f64 * ctx.battle_rules().param_f64(229, Self::LIFE_STEAL_RATIO)).floor() as i32;
        if heal <= 0 {
            return;
        }
        let before = ctx.get_current_hp(side_idx);
        ctx.heal(side_idx, heal);
        let healed = ctx.get_current_hp(side_idx) - before;
        if healed > 0 {
            ctx.add_log(format!("    [异类] 翼系攻击吸血 {} HP", healed));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::damage_result::DamageResult;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn flying_attack() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "翼击".to_string(),
            r#type: "flying".to_string(),
            category: "physical".to_string(),
            power: 40,
            ..Default::default()
        }
    }

    #[test]
    fn grants_choice_only_for_flying_attack() {
        let state = create_test_battle_state();
        assert!(YiLeiTrait
            .get_granted_skill_choice(&state, 0, &flying_attack())
            .is_some());
        let mut non_flying = flying_attack();
        non_flying.r#type = "normal".to_string();
        assert!(YiLeiTrait
            .get_granted_skill_choice(&state, 0, &non_flying)
            .is_none());
    }

    #[test]
    fn dark_branch_heals_full_damage() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().current_hp = 50;
        let result = DamageResult::new(40, 40, 40, 1.0, 1, 40);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            YiLeiTrait.apply_granted_choice_after_damage(
                &mut ctx,
                0,
                1,
                &flying_attack(),
                &result,
                SkillChoice::Dark,
            );
        }
        // 2026.10 公告：吸血 50%→100% ⇒ 40 点伤害回复 40
        assert_eq!(state.sides[0].current_pet().current_hp, 90);
    }
}
