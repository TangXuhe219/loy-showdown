//! 身份锚点（勿以拼音文件名猜特性名）：官方名「虫草多糖」。
//! 来源：S5 爆料图鉴·西瓜虫家族（冬虫夏瓜），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §9）。
//! 官方文本：「草系技能获得1次随机奉献，虫系技能使敌方获得1层寄生。」
//!
//! 实现（ADR-202 B1）：`on_self_skill_used` 按技能系别分流——草系走
//! [EffectContext::grant_random_devotion]（奉献七类既有体系，确定性伪随机）；
//! 虫系走 `add_status_with_source(Parasite)`（记录来源方，寄生 tick 按来源
//! 回复）。奉献种类与官方清单的逐一对表待实装验证（DBT-ENGINE-028-⑥ 同源，
//! 不阻塞骨架）。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

pub struct ChongCaoDuoTangTrait;

impl ChongCaoDuoTangTrait {
    /// 每次草系技能获得的随机奉献次数。
    pub const DEVOTION_PER_GRASS: i32 = 1;
    /// 每次虫系技能施加的寄生层数。
    pub const PARASITE_PER_BUG: i32 = 1;
}

impl Trait for ChongCaoDuoTangTrait {
    /// ADR-404 D：奉献相关（草系技能 ⇒ 随机奉献）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
    }

    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        match skill.r#type.as_str() {
            "grass" => {
                ctx.grant_random_devotion(side_idx, ctx.battle_rules().param_i32(481, Self::DEVOTION_PER_GRASS));
                ctx.add_log(format!("  [虫草多糖] 草系技能 → 获得{v0}次随机奉献",
                v0 = ctx.battle_rules().param_i32(481, Self::DEVOTION_PER_GRASS)));
            }
            "bug" => {
                let opponent_idx = ctx.opponent_index(side_idx);
                ctx.add_status_with_source(
                    opponent_idx,
                    StatusType::Parasite,
                    ctx.battle_rules().param_i32(482, Self::PARASITE_PER_BUG),
                    side_idx,
                );
                ctx.add_log(format!("  [虫草多糖] 虫系技能 → 敌方获得{v0}层寄生",
                v0 = ctx.battle_rules().param_i32(482, Self::PARASITE_PER_BUG)));
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::BattleState;
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["bug".to_string()],
            level: 60,
            trait_name: Some("虫草多糖".to_string()),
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
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![PetBattleState::new(spec("冬虫夏瓜"), 0, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![PetBattleState::new(spec("靶子"), 1, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    fn skill(name: &str, element: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            r#type: element.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn grass_skill_grants_one_devotion() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ChongCaoDuoTangTrait.on_self_skill_used(&mut ctx, 0, &skill("纤维化", "grass"));
        }
        let total: i32 = state.sides[0].devotions.values().sum();
        assert_eq!(total, 1, "草系技能应获得1次随机奉献");
    }

    #[test]
    fn bug_skill_applies_parasite_to_opponent() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ChongCaoDuoTangTrait.on_self_skill_used(&mut ctx, 0, &skill("果粒", "bug"));
        }
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Parasite),
            1,
            "虫系技能应使敌方获得1层寄生"
        );
        // 己方不应误挂。
        assert_eq!(state.sides[0].current_pet().status_stacks(StatusType::Parasite), 0);
    }

    #[test]
    fn other_elements_noop() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ChongCaoDuoTangTrait.on_self_skill_used(&mut ctx, 0, &skill("撞击", "normal"));
        }
        assert!(state.sides[0].devotions.is_empty());
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Parasite), 0);
    }
}
