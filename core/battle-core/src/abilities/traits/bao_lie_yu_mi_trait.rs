use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

/// 爆裂玉米 — 草系技能使敌方获得4层灼烧，火系技能使敌方获得1层寄生。
///
/// 对齐 Flutter `new_version_traits.dart` 的 `BaoLieYuMiTrait`：
/// 走 [`Trait::on_after_skill_damage`]（攻击后附加状态）；状态/防御技能不触发，
/// 敌方已被击败时不附加。
pub struct BaoLieYuMiTrait;

/// 草系技能附带的灼烧层数（官方新版文本：4 层）。
const GRASS_BURN_STACKS: i32 = 4;

/// 火系技能附带的寄生层数（官方新版文本：1 层）。
const FIRE_PARASITE_STACKS: i32 = 1;

impl Trait for BaoLieYuMiTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 状态/防御技能不触发；敌方已击败不附加状态
        if skill.is_status() || skill.is_defense() || defender_defeated {
            return;
        }
        match skill.r#type.as_str() {
            "grass" => {
                ctx.add_status(defender_idx, StatusType::Burn, ctx.battle_rules().param_i32(467, GRASS_BURN_STACKS));
                ctx.add_log(format!(
                    "  [爆裂玉米] 草系技能使敌方获得{}层灼烧",
                    ctx.battle_rules().param_i32(467, GRASS_BURN_STACKS)
                ));
            }
            "fire" => {
                // 寄生带来源（heal_parasiter 按 spec.id 回复；审计 P0-4）
                ctx.add_status_with_source(defender_idx, StatusType::Parasite, ctx.battle_rules().param_i32(466, FIRE_PARASITE_STACKS), attacker_idx);
                ctx.add_log(format!(
                    "  [爆裂玉米] 火系技能使敌方获得{}层寄生",
                    ctx.battle_rules().param_i32(466, FIRE_PARASITE_STACKS)
                ));
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_skill_spec::BattleSkillSpec;

    fn skill_of(ty: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: format!("测试{ty}技能"),
            r#type: ty.to_string(),
            ..Default::default()
        }
    }

    /// 最小战场：双方各 1 只精灵（复用引擎测试惯例的手写构造）。
    fn make_state() -> crate::models::battle_state::BattleState {
        use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
        use crate::models::pet_battle_state::PetBattleState;
        use crate::BattleSide;
        let make_spec = |id: &str| BattlePetSpec {
            id: id.to_string(),
            name: format!("精灵{id}"),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: None,
            skills: vec![],
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let pet = PetBattleState {
                spec: make_spec(&format!("pet_{side_idx}")),
                instance_id: side_idx as i32,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            };
            sides.push(BattleSide {
                pets: vec![pet],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        crate::models::battle_state::BattleState {
            sides,
            turn: 1,
            ..Default::default()
        }
    }

    fn stacks(state: &crate::models::battle_state::BattleState, ty: StatusType) -> i32 {
        state.sides[1]
            .current_pet()
            .status_stacks(ty)
    }

    #[test]
    fn grass_skill_applies_burn_4() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 1);
            BaoLieYuMiTrait.on_after_skill_damage(
                &mut ctx, 0, 1, &skill_of("grass"), 1.0, 3, false, 50,
            );
        }
        assert_eq!(stacks(&state, StatusType::Burn), GRASS_BURN_STACKS);
    }

    #[test]
    fn fire_skill_applies_parasite_1() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 1);
            BaoLieYuMiTrait.on_after_skill_damage(
                &mut ctx, 0, 1, &skill_of("fire"), 1.0, 3, false, 50,
            );
        }
        assert_eq!(stacks(&state, StatusType::Parasite), FIRE_PARASITE_STACKS);
    }

    #[test]
    fn other_types_and_status_skills_noop() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 1);
            let water = skill_of("water");
            BaoLieYuMiTrait.on_after_skill_damage(
                &mut ctx, 0, 1, &water, 1.0, 3, false, 50,
            );
            // 状态类草系技能不触发
            let mut status_grass = skill_of("grass");
            status_grass.category = "status".to_string();
            BaoLieYuMiTrait.on_after_skill_damage(
                &mut ctx, 0, 1, &status_grass, 1.0, 0, false, 0,
            );
        }
        assert_eq!(stacks(&state, StatusType::Burn), 0, "水系/状态技能不应附加灼烧");
    }
}
