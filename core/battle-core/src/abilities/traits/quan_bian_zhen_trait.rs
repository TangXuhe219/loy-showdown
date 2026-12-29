use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 完全偏振 — 抵抗自己携带技能系别的攻击伤害（不论原本是否克制）。
///
/// 无状态、const 构造。纯查询型特性，不依赖 traitBuffs 层数存储。
pub struct QuanBianZhenTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub QuanBianZhenTrait);

impl QuanBianZhenTrait {
    /// 覆盖后的属性克制倍率：0.5（按"抵抗"计算）。
        const RESIST_MODIFIER: f64 = 0.5;
}

impl Trait for QuanBianZhenTrait {
    crate::balance::bind_handler!();
    fn get_type_modifier_override(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _original_modifier: f64,
    ) -> Option<f64> {
        // 查询防御方携带技能的系别集合（排除通用聚能/特性伪技，ADR-561）
        let defender = state.sides[defender_idx].current_pet();
        let carried_types: std::collections::HashSet<String> = defender
            .carried_skills()
            .into_iter()
            .filter(|s| s.is_carried_combat_skill())
            .map(|s| s.r#type)
            .collect();

        // 攻击方技能系别 ∈ 防御方携带技能系别集合 → 按抵抗计算
        if carried_types.contains(skill.r#type.as_str()) {
            Some(self.bound_rules().param_f64(199, Self::RESIST_MODIFIER))
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;

    fn skill(id: &str, ty: &str, is_common: bool) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            r#type: ty.to_string(),
            is_common,
            ..Default::default()
        }
    }

    #[test]
    fn ignores_common_and_trait_pseudo_skill_types() {
        let defender = PetBattleState {
            spec: BattlePetSpec {
                id: "def".into(),
                name: "防御方".into(),
                skills: vec![
                    skill("skill_7000010", "dark", true),
                    skill("skill_200191", "ghost", false),
                    skill("skill_7000101", "fire", false),
                ],
                ..Default::default()
            },
            ..Default::default()
        };
        let mut sides = vec![BattleSide::default(), BattleSide::default()];
        sides[1].pets = vec![defender];
        let state = BattleState {
            sides,
            ..Default::default()
        };
        let override_for = |ty: &str| {
            let probe = BattleSkillSpec {
                r#type: ty.to_string(),
                ..Default::default()
            };
            QuanBianZhenTrait.get_type_modifier_override(&state, 0, 1, &probe, 2.0)
        };
        assert_eq!(override_for("fire"), Some(0.5), "携带战斗技能系别 → 抵抗");
        assert_eq!(override_for("dark"), None, "聚能系别不计入携带战斗技能");
        assert_eq!(override_for("ghost"), None, "特性伪技系别不计入携带战斗技能");
    }
}
