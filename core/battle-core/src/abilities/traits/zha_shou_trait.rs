use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::team_mark::MarkType;

/// 扎手 — 每受到 1 次技能攻击（不含连击），敌方获得 1 层棘刺印记（官方文本）。
///
/// 走 `on_after_taking_damage_mut`（每次技能行动一次，主段合计伤害），
/// 与「乌龟塔理论」同型；只读版 `on_after_damage_taken` 无法变更状态，已不再使用。
pub struct ZhaShouTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhaShouTrait);

impl Trait for ZhaShouTrait {
    crate::balance::bind_handler!();
    fn on_after_taking_damage_mut(
        &self,
        state: &mut BattleState,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        damage: i32,
        _type_modifier: f64,
        _hit_count: i32,
    ) {
        if damage <= 0 || state.sides[attacker_idx].current_pet().fainted {
            return;
        }
        state.sides[attacker_idx].add_mark(MarkType::Thorn, self.bound_rules().param_i32(435, 1));
        state.add_log(format!("    [扎手] 敌方获得 {v0} 层棘刺印记",
                v0 = self.bound_rules().param_i32(435, 1)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn adds_thorn_mark_to_attacker() {
        let mut state = create_test_battle_state();
        ZhaShouTrait.on_after_taking_damage_mut(
            &mut state,
            1,
            0,
            &BattleSkillSpec::default(),
            10,
            1.0,
            1,
        );
        assert_eq!(state.sides[1].stacks_of(MarkType::Thorn), 1);
    }

    #[test]
    fn no_mark_without_damage() {
        let mut state = create_test_battle_state();
        ZhaShouTrait.on_after_taking_damage_mut(
            &mut state,
            1,
            0,
            &BattleSkillSpec::default(),
            0,
            1.0,
            1,
        );
        assert_eq!(state.sides[1].stacks_of(MarkType::Thorn), 0);
    }
}
