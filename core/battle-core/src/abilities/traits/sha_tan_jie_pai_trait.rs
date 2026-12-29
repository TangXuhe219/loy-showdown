//! 身份锚点（勿以拼音文件名猜特性名）：官方名「沙滩节拍」。
//! 来源：S5 爆料图鉴·蟹蟹椰家族（沙咔蟹），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §6）。
//! 官方文本：「使用水系技能后，下次行动草系技能能耗-3。」
//!
//! 实现（ADR-202 B1）：`on_self_skill_used` 双向驱动——用冰系/水系技能置
//! 待触发标志；消耗走 [Trait::get_self_cost_increase]（costChange 乘区，
//! 负值即减耗，最终能耗下限 0 由引擎保证），当查询到草系技能且标志在位时
//! 返回 -3；标志的实际消费在草系技能的 `on_self_skill_used`（成本计算先于
//! 技能广播，时序成立）。换下场标志清除（is_permanent=false，官方文本
//! 未言及保留，按瞬态处理——若实装证实跨换人保留，收敛时改 true）。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

pub struct ShaTanJiePaiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShaTanJiePaiTrait);

impl ShaTanJiePaiTrait {
    /// 待触发标志 key。
    pub const PENDING_KEY: &'static str = "沙滩节拍_待减耗";
    /// 草系减耗值。
    pub const COST_REDUCTION: i32 = 3;
}

impl Trait for ShaTanJiePaiTrait {
    crate::balance::bind_handler!();
    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        match skill.r#type.as_str() {
            // 草系技能行动：消费待触发标志（其成本计算已在上游享受 -3）。
            "grass" => {
                if ctx.get_trait_buff_stacks(side_idx, Self::PENDING_KEY) > 0 {
                    ctx.add_trait_buff(side_idx, Self::PENDING_KEY, 0);
                    ctx.add_log("  [沙滩节拍] 草系技能行动，减耗已兑现".to_string());
                }
            }
            // 水系技能后：置「下次行动草系 -3」标志。
            "water" => {
                ctx.add_trait_buff(side_idx, Self::PENDING_KEY, 1);
                ctx.add_log(format!("  [沙滩节拍] 使用水系技能 → 下次行动草系技能能耗-{v0}",
                v0 = self.bound_rules().param_i32(803, Self::COST_REDUCTION)));
            }
            _ => {}
        }
    }

    /// 草系技能能耗减 3（costChange 通道负值 = 减耗）。
    fn get_self_cost_increase(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if skill.r#type != "grass" {
            return 0;
        }
        let pending = state.sides[side_idx]
            .current_pet()
            .trait_buffs
            .get(Self::PENDING_KEY)
            .copied()
            .unwrap_or(0);
        if pending > 0 {
            -self.bound_rules().param_i32(803, Self::COST_REDUCTION)
        } else {
            0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["water".to_string()],
            level: 60,
            trait_name: Some("沙滩节拍".to_string()),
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
                    pets: vec![PetBattleState::new(spec("沙咔蟹"), 0, 100, 10, 10)],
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
    fn water_then_grass_gets_discount() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            // 水系技能 → 置标志。
            ShaTanJiePaiTrait.on_self_skill_used(&mut ctx, 0, &skill("水刃", "water"));
        }
        {
            let pet = state.sides[0].current_pet();
            assert_eq!(
                ShaTanJiePaiTrait.get_self_cost_increase(&state, 0, &skill("仙人掌刺击", "grass")),
                -3,
                "标志在位时草系技能 -3"
            );
            assert_eq!(
                ShaTanJiePaiTrait.get_self_cost_increase(&state, 0, &skill("间歇泉", "water")),
                0,
                "非草系技能不受影响"
            );
            let _ = pet;
        }
        {
            // 草系技能行动 → 消费标志（模拟广播时序：成本计算已先行享受 -3）。
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ShaTanJiePaiTrait.on_self_skill_used(&mut ctx, 0, &skill("仙人掌刺击", "grass"));
        }
        assert_eq!(
            ShaTanJiePaiTrait.get_self_cost_increase(&state, 0, &skill("仙人掌刺击", "grass")),
            0,
            "标志已消费，仅下次行动生效"
        );
    }

    #[test]
    fn no_water_no_discount() {
        let state = make_state();
        assert_eq!(
            ShaTanJiePaiTrait.get_self_cost_increase(&state, 0, &skill("仙人掌刺击", "grass")),
            0
        );
    }
}
