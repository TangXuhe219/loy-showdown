use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 热成像 — 若上回合双方有精灵使用火系技能，本回合自己携带的虫系技能威力 +100%。
///
/// 描述来源：seed.db `traits` 表（Bwiki 实页核验 2026-09-15，ADR-042 批次 1）。
/// 实现通道：与"破空/顺风"相同的 `get_power_modifier` 百分比通道（每次技能独立判定）。
/// 条件数据：`last_turn_used_skill_types`（ADR-042 基建，回合末快照轮转）。
pub struct ReChengXiangTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ReChengXiangTrait);

impl ReChengXiangTrait {
    /// 威力提升比例（+100% = 1.0）。
    const POWER_BONUS: f64 = 1.0;
    /// 触发条件系别：火系。
    const TRIGGER_ELEMENT: &str = "fire";
    /// 受益技能系别：虫系。
    const BENEFIT_ELEMENT: &str = "bug";
}

impl Trait for ReChengXiangTrait {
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
            self.bound_rules().param_f64(201, Self::POWER_BONUS)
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
    fn test_bonus_when_fire_used_last_turn() {
        let mut state = BattleState::default();
        state.last_turn_used_skill_types.insert("fire".to_string());
        let t = ReChengXiangTrait;
        assert_eq!(
            t.get_power_modifier(&state, 0, &make_skill("bug")),
            1.0,
            "上回合有火系 → 本回合虫系技能威力 +100%"
        );
    }

    #[test]
    fn test_no_bonus_for_other_elements() {
        let mut state = BattleState::default();
        state.last_turn_used_skill_types.insert("fire".to_string());
        let t = ReChengXiangTrait;
        assert_eq!(t.get_power_modifier(&state, 0, &make_skill("ice")), 0.0, "非虫系不受益");
        assert_eq!(t.get_power_modifier(&state, 0, &make_skill("fire")), 0.0, "火系自身不受益");
    }

    #[test]
    fn test_no_bonus_without_fire_last_turn() {
        let mut state = BattleState::default();
        state.last_turn_used_skill_types.insert("water".to_string());
        let t = ReChengXiangTrait;
        assert_eq!(
            t.get_power_modifier(&state, 0, &make_skill("bug")),
            0.0,
            "上回合无火系 → 不触发"
        );
    }
}
