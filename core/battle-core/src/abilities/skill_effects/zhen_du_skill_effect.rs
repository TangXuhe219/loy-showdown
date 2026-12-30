//! 身份锚点（勿以拼音文件名猜技能名）：官方名「鸩毒」，种子库 skill_uid=806264409c35e824。
use crate::abilities::skill_effect::SkillEffect;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 鸩毒 — 敌方每有 1 层中毒效果，本次技能威力 +10；应对状态：改为每层 +40。
///
/// 中毒层数口径（语料实证 2026-12-26）：防守方精灵级中毒状态层数
/// （`StatusType::Poison`）+ 防守方 side 级中毒印记层数（`MarkType::Poison`）。
/// 434203 T14 两层并存（4+8）实测 +480 威力；143170 T2 仅印记 1 层实测 +40；
/// 245087 T2 仅状态 6 层实测 +60。
///
/// 应对判定双通道：引擎 counter 成功阶段走 `get_counter_success_fixed_power_bonus`
/// （+40/层）；回放协议「应对！X」变体行直接以变体名结算（未置 counter 标志）走
/// `get_conditional_fixed_power_bonus`（+40/层），两者互斥不叠加（counter 阶段
/// conditional 返回 0）。普通施放走 conditional +10/层。
pub struct ZhenDuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhenDuSkillEffect);

impl ZhenDuSkillEffect {
    fn poison_layers(state: &BattleState, attacker_idx: usize) -> i32 {
        let defender_idx = state.opponent_index(attacker_idx);
        let status = state.sides[defender_idx]
            .current_pet()
            .status_effects
            .iter()
            .filter(|s| s.r#type == StatusType::Poison)
            .map(|s| s.stacks)
            .sum::<i32>();
        let mark = state.sides[defender_idx].stacks_of(MarkType::Poison);
        status.max(0) + mark.max(0)
    }
}

impl SkillEffect for ZhenDuSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 正常应对成功由 counter 分支记 +40/层（下方），避免 10+40 双计。
        if state.phase_context.counter_success_side == Some(attacker_idx) {
            return 0;
        }
        let layers = Self::poison_layers(state, attacker_idx);
        let per_layer = if skill
            .name
            .starts_with(BattleSkillSpec::COUNTER_SKILL_PREFIX)
        {
            self.bound_rules().param_i32(882, 40)
        } else {
            self.bound_rules().param_i32(925, 10)
        };
        per_layer * layers
    }

    fn get_counter_success_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        self.bound_rules().param_i32(882, 40) * Self::poison_layers(state, attacker_idx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::status_effect::StatusEffect;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn bonus_scales_with_defender_poison_stacks() {
        let effect = ZhenDuSkillEffect;
        let skill = BattleSkillSpec::default();

        // 负例：防守方无中毒 → 加成 0
        let state = create_test_battle_state();
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state, 0, &skill), 0);

        // 防守方 3 层中毒 → +120
        let mut state3 = create_test_battle_state();
        state3.sides[1].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 3,
            parasited_by: None,
        });
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state3, 0, &skill), 120);

        // 1 层 → +40
        let mut state1 = create_test_battle_state();
        state1.sides[1].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 1,
            parasited_by: None,
        });
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state1, 0, &skill), 40);
    }

    #[test]
    fn own_poison_stacks_do_not_count() {
        let effect = ZhenDuSkillEffect;
        let skill = BattleSkillSpec::default();
        // 负例：中毒在攻击方自己身上（防守方无）→ 加成 0
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 5,
            parasited_by: None,
        });
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state, 0, &skill), 0);

        // 非中毒状态（灼烧）不计入
        let mut burn_state = create_test_battle_state();
        burn_state.sides[1].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Burn,
            stacks: 4,
            parasited_by: None,
        });
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&burn_state, 0, &skill), 0);
    }

    #[test]
    fn versioned_counter_variant_matches_the_callback() {
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Poison, 3);
        let mut effect = ZhenDuSkillEffect;
        let (mut ints, rates) = crate::parameters::tests::inputs();
        ints[882].1 = 23;
        let values = crate::parameters::Parameters::load(crate::parameters::SCHEMA, &ints, &rates).unwrap();
        let rules = crate::balance::sample("test", 3, "", 0.0, 0).with_parameters(values).unwrap();
        effect.bind_parameters(&std::sync::Arc::new(rules));
        let mut skill = BattleSkillSpec::default();
        skill.name = format!("{}鸩毒", BattleSkillSpec::COUNTER_SKILL_PREFIX);
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state, 0, &skill), 69);
        assert_eq!(effect.get_conditional_fixed_power_bonus(&state, 0, &skill), 69);
        state.phase_context.counter_success_side = Some(0);
        assert_eq!(effect.get_conditional_fixed_power_bonus(&state, 0, &skill), 0);
    }

}
