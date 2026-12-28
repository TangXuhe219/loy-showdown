use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::team_mark::MarkType;

/// 诅咒 — 每受到 1 次技能攻击（不含连击），敌方获得 1 层暗涌印记（官方文本）。
///
/// 走 `on_after_taking_damage_mut`（每次技能行动一次，主段合计伤害）。
pub struct ZuZhouTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZuZhouTrait);

impl Trait for ZuZhouTrait {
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
        state.sides[attacker_idx].add_mark(MarkType::DarkSurge, self.bound_rules().param_i32(458, 1));
        state.add_log(format!("    [诅咒] 敌方获得 {v0} 层暗涌印记",
                v0 = self.bound_rules().param_i32(458, 1)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn adds_dark_surge_mark_to_attacker() {
        let mut state = create_test_battle_state();
        ZuZhouTrait.on_after_taking_damage_mut(
            &mut state,
            1,
            0,
            &BattleSkillSpec::default(),
            10,
            1.0,
            1,
        );
        assert_eq!(state.sides[1].stacks_of(MarkType::DarkSurge), 1);
    }
}
