use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::team_mark::MarkType;

/// 风速仪 — 携带的技能每累计传动 8，自己获得 1 层风起印记。
///
/// 描述来源：seed.db `traits` 表（量风碗/测风蝉特性，Bwiki 实页核验 2026-09-15，ADR-042 批次 2）。
///
/// 实现口径（ADR-042 D6，待实测校正）：
/// - 「累计传动」= pre_turn_phase_resolver 传动结算时本回合消耗的初始传动值总和
///   （与传动计算器口径一致：锁定槽 0 / 覆写值优先 / 否则技能原始传动值），
///   累计在 per-pet `transmission_consumed`（ADR-042 基建）；
/// - 兑换：回合末（on_turn_end）按 `drain_transmission_marks(side, 8)` 取整兑换为
///   风起印记（MarkType::Wind），余数保留在累计值中（跨回合滚动）；
/// - 持有者需当场（回合末特性仅在当场分发）；离场期间不结算、累计值保留。
pub struct FengSuYiTrait;

impl FengSuYiTrait {
    /// 每多少点累计传动兑换 1 层风起印记。
    const TRANSMISSION_PER_MARK: i32 = 8;
}

impl Trait for FengSuYiTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let marks = ctx.drain_transmission_marks(side_idx, ctx.battle_rules().param_i32(516, Self::TRANSMISSION_PER_MARK));
        if marks > 0 {
            ctx.add_mark(side_idx, MarkType::Wind, marks);
            ctx.add_log(format!(
                "    [风速仪] 累计传动兑换 {} 层风起印记",
                marks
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
                    pets: vec![make_pet("量风碗")],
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
    fn test_converts_8_transmission_to_one_wind_mark() {
        let mut state = make_state();
        state.sides[0].current_pet_mut().transmission_consumed = 8;
        let t = FengSuYiTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].stacks_of(MarkType::Wind), 1, "累计 8 传动 → 1 层风起");
        assert_eq!(state.sides[0].current_pet().transmission_consumed, 0, "兑换后清零");
    }

    #[test]
    fn test_remainder_carries_over() {
        let mut state = make_state();
        state.sides[0].current_pet_mut().transmission_consumed = 10;
        let t = FengSuYiTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].stacks_of(MarkType::Wind), 1);
        assert_eq!(state.sides[0].current_pet().transmission_consumed, 2, "余数 2 保留");
    }

    #[test]
    fn test_no_mark_below_threshold() {
        let mut state = make_state();
        state.sides[0].current_pet_mut().transmission_consumed = 7;
        let t = FengSuYiTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].stacks_of(MarkType::Wind), 0, "不足 8 不兑换");
        assert_eq!(state.sides[0].current_pet().transmission_consumed, 7);
    }
}
