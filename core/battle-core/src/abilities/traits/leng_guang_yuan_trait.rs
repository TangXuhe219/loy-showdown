use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 冷光源 — 若上回合双方有精灵使用翼系技能，本回合自己携带的冰系技能威力 +100%。
///
/// 描述来源：seed.db `traits` 表（Bwiki 实页核验 2026-09-15，ADR-042 批次 1）。
/// 与"热成像"同构（条件系别=翼系，受益系别=冰系），共用 ADR-042 系别历史基建。
pub struct LengGuangYuanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LengGuangYuanTrait);

impl LengGuangYuanTrait {
    /// 威力提升比例（+100% = 1.0）。
    const POWER_BONUS: f64 = 1.0;
    /// 触发条件系别：翼系。
    const TRIGGER_ELEMENT: &str = "flying";
    /// 受益技能系别：冰系。
    const BENEFIT_ELEMENT: &str = "ice";
}

impl Trait for LengGuangYuanTrait {
    crate::balance::bind_handler!();
    fn get_power_modifier(
        &self,
        state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        if skill.r#type == Self::BENEFIT_ELEMENT
            && state.last_turn_used_skill_types.contains(Self::TRIGGER_ELEMENT)
        {
            self.bound_rules().param_f64(157, Self::POWER_BONUS)
        } else {
            0.0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_skill(element: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            r#type: element.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn test_bonus_when_flying_used_last_turn() {
        let mut state = BattleState::default();
        state.last_turn_used_skill_types.insert("flying".to_string());
        let t = LengGuangYuanTrait;
        assert_eq!(
            t.get_power_modifier(&state, 0, &make_skill("ice")),
            1.0,
            "上回合有翼系 → 本回合冰系技能威力 +100%"
        );
    }

    #[test]
    fn test_no_bonus_for_other_elements() {
        let mut state = BattleState::default();
        state.last_turn_used_skill_types.insert("flying".to_string());
        let t = LengGuangYuanTrait;
        assert_eq!(t.get_power_modifier(&state, 0, &make_skill("bug")), 0.0, "非冰系不受益");
    }

    #[test]
    fn test_no_bonus_without_flying_last_turn() {
        let state = BattleState::default();
        let t = LengGuangYuanTrait;
        assert_eq!(
            t.get_power_modifier(&state, 0, &make_skill("ice")),
            0.0,
            "上回合无翼系 → 不触发"
        );
    }
}
