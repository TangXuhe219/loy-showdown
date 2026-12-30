use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::team_mark::MarkType;

/// 乌龟塔理论 — 每受到 1 次攻击伤害，敌方获得 3 层星陨印记。
///
/// 描述来源：seed.db `traits` 表（玳龟/玳塔特性，Bwiki 实页核验 2026-09-15，ADR-042 批次 2）。
///
/// 一次技能按完整连击段数累计，含致命连击。
pub struct WuGuiTaLiLunTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub WuGuiTaLiLunTrait);

impl WuGuiTaLiLunTrait {
    /// 每次受击给敌方叠加的星陨层数。
    const METEOR_STACKS_PER_HIT: i32 = 3;
}

impl Trait for WuGuiTaLiLunTrait {
    crate::balance::bind_handler!();
    fn on_after_taking_damage_mut(
        &self,
        state: &mut BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        damage: i32,
        _type_modifier: f64,
        hit_count: i32,
    ) {
        // 仅实际伤害触发（对齐刺肤：damage <= 0 不算"受到伤害"）
        if damage <= 0 {
            return;
        }
        let stacks = self.bound_rules().param_i32(822, Self::METEOR_STACKS_PER_HIT) * hit_count.max(1);
        state.sides[attacker_idx].add_mark(MarkType::Meteor, stacks);
        let holder = state.sides[defender_idx].current_pet().spec.name.clone();
        state.add_log(format!(
            "    [乌龟塔理论] {} 受击，敌方获得 {} 层星陨印记",
            holder, stacks
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let make_pet = |name: &str| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("玳龟")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    #[test]
    fn test_adds_meteor_stacks_to_attacker_on_damage() {
        let mut state = make_state();
        let skill = BattleSkillSpec::default();
        let t = WuGuiTaLiLunTrait;
        t.on_after_taking_damage_mut(&mut state, 1, 0, &skill, 30, 1.0, 1);
        assert_eq!(
            state.sides[1].stacks_of(MarkType::Meteor),
            3,
            "受击一次 → 敌方 3 层星陨"
        );
    }

    #[test]
    fn test_stacks_accumulate_per_hit() {
        let mut state = make_state();
        let skill = BattleSkillSpec::default();
        let t = WuGuiTaLiLunTrait;
        t.on_after_taking_damage_mut(&mut state, 1, 0, &skill, 20, 1.0, 1);
        t.on_after_taking_damage_mut(&mut state, 1, 0, &skill, 20, 1.0, 1);
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 6, "两次受击累计 6 层");
    }

    #[test]
    fn test_no_trigger_on_zero_damage_but_lethal_combo_counts() {
        let mut state = make_state();
        let skill = BattleSkillSpec::default();
        let t = WuGuiTaLiLunTrait;
        t.on_after_taking_damage_mut(&mut state, 1, 0, &skill, 0, 1.0, 1);
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 0, "无实际伤害不触发");
        state.sides[0].current_pet_mut().fainted = true;
        t.on_after_taking_damage_mut(&mut state, 1, 0, &skill, 30, 1.0, 3);
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 9, "致命连击按整招计数");
    }
}
