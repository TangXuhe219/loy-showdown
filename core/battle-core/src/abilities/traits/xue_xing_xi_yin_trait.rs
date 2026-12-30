use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 血型吸引 — 敌方每携带1种系别的技能，技能威力+10（固定值）。
///
/// 实际统计口径（2026-12-26 校准）：只数**携带技能**（4 格主动技），排除
/// 通用「聚能」与特性伪技（如「最好的伙伴」200191）——回放 bundle 把它们也放进
/// 技能面，旧实现把聚能暗系/特性伪技幽灵系也算入（363495 T14：6 种 → 实为 4 种，
/// 先发制人威力 115 → 95，伤害 444 → 367 与观测一致）。
pub struct XueXingXiYinTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XueXingXiYinTrait);

impl Trait for XueXingXiYinTrait {
    crate::balance::bind_handler!();
    fn get_fixed_power_modifier(&self, state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> i32 {
        let enemy = state.sides[1 - _side_idx].current_pet();
        let type_count: usize = enemy
            .carried_skills()
            .into_iter()
            .filter(BattleSkillSpec::is_carried_combat_skill)
            .map(|s| s.r#type.clone())
            .collect::<std::collections::HashSet<_>>()
            .len();
        type_count as i32 * self.bound_rules().param_i32(402, 10)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;

    fn skill(id: &str, name: &str, ty: &str, is_common: bool) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            name: name.to_string(),
            r#type: ty.to_string(),
            is_common,
            ..Default::default()
        }
    }

    #[test]
    fn counts_only_carried_combat_skill_types() {
        let enemy = PetBattleState {
            spec: BattlePetSpec {
                id: "enemy".into(),
                name: "敌方".into(),
                skills: vec![
                    skill("skill_7000010", "聚能", "dark", true),
                    skill("skill_200191", "最好的伙伴", "ghost", false),
                    skill("skill_7000101", "火焰", "fire", false),
                    skill("skill_7000102", "火苗", "fire", false),
                    skill("skill_7000103", "水柱", "water", false),
                ],
                ..Default::default()
            },
            ..Default::default()
        };
        let mut sides = vec![BattleSide::default(), BattleSide::default()];
        sides[1].pets = vec![enemy];
        let state = BattleState {
            sides,
            ..Default::default()
        };
        let probe = BattleSkillSpec::default();
        assert_eq!(
            XueXingXiYinTrait.get_fixed_power_modifier(&state, 0, &probe),
            20,
            "只数 4 格主动技的系别（火/水=2 种 ×10），排除聚能暗系与特性伪技幽灵系"
        );
    }
}
