use crate::abilities::ability_hooks::{CounterAttack, DamageSource};
use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 偏振 — 受到自己携带技能系别的攻击伤害 -40%（独立乘算减伤）。
///
/// 无状态、const 构造。纯查询型特性，不依赖 traitBuffs 层数存储。
pub struct PolarizationTrait;

impl PolarizationTrait {
    /// 独立减伤倍率：0.6（-40%）。
        const DAMAGE_REDUCE_MODIFIER: f64 = 0.6;
}

impl Trait for PolarizationTrait {
    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        attack_type: &str,
        source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        let defender = state.sides[defender_idx].current_pet();
        // 刺肤是当前唯一的无属性反击。仅在偏振匹配时按普通系查当前技能面，
        // 不改变反击的本系、克制或其他受击特性。镜像反射会整场替换原技能。
        if source == DamageSource::CounterAttack && attack_type == CounterAttack::TYPELESS_TYPE {
            let has_normal = (0..)
                .map_while(|slot| defender.action_skill_ref(slot).map(|skill| (slot, skill)))
                .any(|(slot, skill)| !defender.vacant_morph(slot) && skill.r#type == "normal");
            return if has_normal { Self::DAMAGE_REDUCE_MODIFIER } else { 1.0 };
        }

        // 查询防御方携带技能的系别集合（排除通用聚能/特性伪技，ADR-561）
        let carried_types: std::collections::HashSet<String> = defender
            .carried_skills()
            .into_iter()
            .filter(|s| s.is_carried_combat_skill())
            .map(|s| s.r#type)
            .collect();

        // 攻击系别 ∈ 防御方携带技能系别集合 → 独立 ×0.6 减伤
        if carried_types.contains(attack_type) {
            Self::DAMAGE_REDUCE_MODIFIER
        } else {
            1.0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::ability_hooks::DamageSource;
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
        let reduce = |attack_type: &str| {
            PolarizationTrait.get_incoming_damage_modifier(
                &state,
                1,
                attack_type,
                DamageSource::MainSkill,
                2,
            )
        };
        assert_eq!(reduce("fire"), 0.6, "携带战斗技能系别 → 触发减伤");
        assert_eq!(reduce("dark"), 1.0, "聚能系别不计入携带战斗技能");
        assert_eq!(reduce("ghost"), 1.0, "特性伪技系别不计入携带战斗技能");
    }
}
