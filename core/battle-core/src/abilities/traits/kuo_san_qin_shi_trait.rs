use crate::abilities::r#trait::Trait;
use crate::abilities::rule_capability::RuleCapability;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 扩散侵蚀 — 使用水系技能后，敌方获得中毒，获得层数等于中毒印记层数的2倍。
///
/// 官方文本（种子库 `traits` 200115）为唯一语义真源（CORR-BATTLE-003）：
/// - 触发时机：`on_after_skill_damage`（攻击/状态/防御技能结算后均派发），
///   条件为本次技能属性 = 水系（`skill.type == "water"`）；
/// - 数值口径：中毒层数 = **敌方当前中毒印记层数 × 2**（不是印记翻倍）；
/// - 目标阵亡（`defender_defeated`）时不再施加——效果与所用技能同一时机生效，
///   阵亡后强制换上场的精灵不受影响（2026-10-23 用户裁定）。
pub struct KuoSanQinShiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub KuoSanQinShiTrait);

impl KuoSanQinShiTrait {
    /// 中毒层数相对中毒印记层数的倍率。
    pub const POISON_PER_MARK: i32 = 2;
}

impl Trait for KuoSanQinShiTrait {
    crate::balance::bind_handler!();
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::StatusConversion {
            from: "poison_mark".to_string(),
            to: "poison_status".to_string(),
            ratio: self.bound_rules().param_i32(541, Self::POISON_PER_MARK) as f64,
        }]
    }

    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if skill.r#type != "water" {
            return;
        }
        // 阵亡后由强制换人接管：本效果不波及新上场的精灵。
        if defender_defeated {
            return;
        }
        let mark_stacks = ctx.get_mark_stacks(defender_idx, MarkType::Poison);
        let stacks = mark_stacks * ctx.battle_rules().param_i32(541, Self::POISON_PER_MARK);
        if stacks <= 0 {
            return;
        }
        let before = ctx.get_poison_stacks(defender_idx);
        ctx.add_status(defender_idx, StatusType::Poison, stacks);
        let applied = ctx.get_poison_stacks(defender_idx) - before;
        if applied > 0 {
            ctx.add_log(format!(
                "    [扩散侵蚀] 敌方获得中毒 {} 层（中毒印记 {} 层×{}）",
                applied,
                mark_stacks,
                ctx.battle_rules().param_i32(541, Self::POISON_PER_MARK)
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_pet(name: &str, types: &[&str]) -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                types: types.iter().map(|t| t.to_string()).collect(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        }
    }

    fn make_state(defender_types: &[&str]) -> BattleState {
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("琉璃水母", &["water", "poison"])],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", defender_types)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    fn water_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "水枪".to_string(),
            r#type: "water".to_string(),
            ..Default::default()
        }
    }

    fn run_trait(state: &mut BattleState, skill: &BattleSkillSpec, defeated: bool) {
        let t = KuoSanQinShiTrait;
        let mut ctx = EngineContext::new(state, 0, 1);
        t.on_after_skill_damage(&mut ctx, 0, 1, skill, 1.0, 1, defeated, 0);
    }

    #[test]
    fn water_skill_grants_poison_equal_to_double_marks() {
        let mut state = make_state(&["normal"]);
        state.sides[1].add_mark(MarkType::Poison, 3);
        run_trait(&mut state, &water_skill(), false);
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            6,
            "3 层中毒印记 → 敌方获得 6 层中毒"
        );
    }

    #[test]
    fn non_water_skill_does_not_trigger() {
        let mut state = make_state(&["normal"]);
        state.sides[1].add_mark(MarkType::Poison, 3);
        let skill = BattleSkillSpec {
            name: "撞击".to_string(),
            r#type: "normal".to_string(),
            ..Default::default()
        };
        run_trait(&mut state, &skill, false);
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            0,
            "非水系技能不触发"
        );
    }

    #[test]
    fn no_poison_mark_grants_nothing() {
        let mut state = make_state(&["normal"]);
        run_trait(&mut state, &water_skill(), false);
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            0,
            "无中毒印记时层数为 0，不施加"
        );
    }

    #[test]
    fn defeated_defender_does_not_affect_switch_in() {
        let mut state = make_state(&["normal"]);
        state.sides[1].add_mark(MarkType::Poison, 5);
        run_trait(&mut state, &water_skill(), true);
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            0,
            "阵亡时不施加，避免波及强制换上场的精灵"
        );
    }

    #[test]
    fn poison_type_defender_is_immune() {
        let mut state = make_state(&["poison"]);
        state.sides[1].add_mark(MarkType::Poison, 4);
        run_trait(&mut state, &water_skill(), false);
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            0,
            "毒系精灵免疫中毒（属性免疫通道）"
        );
    }
}
