use crate::abilities::r#trait::Trait;
use crate::abilities::rule_capability::RuleCapability;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 蚀刻 — 回合结束时，敌方每 2 层中毒转化为 1 层中毒印记。
///
/// 官方文本（种子库 `traits` 200187）为唯一语义真源（CORR-BATTLE-003）。
/// 2026-10-23 用户裁定：
/// - **成对转化**：3 层中毒 → 1 层中毒印记 + 剩 1 层中毒（不吞余数）；
/// - **毒印记优先于中毒**：转化在回合末特性阶段（`on_turn_end`）完成，
///   同回合状态 tick 中中毒印记先结算、中毒状态后结算（引擎既有顺序）；
/// - 双方回合末效果按速度序结算（CORR-BATTLE-001），故持有者先手时新印记
///   当回合参与 tick、后手时顺延到下一回合。
pub struct ShiKeTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShiKeTrait);

impl ShiKeTrait {
    /// 每几层中毒转化为 1 层中毒印记。
    pub const POISON_PER_MARK: i32 = 2;
}

impl Trait for ShiKeTrait {
    crate::balance::bind_handler!();
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::StatusConversion {
            from: "poison_status".to_string(),
            to: "poison_mark".to_string(),
            ratio: 1.0 / self.bound_rules().param_i32(808, Self::POISON_PER_MARK) as f64,
        }]
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let enemy_idx = ctx.opponent_index(side_idx);
        let poison_stacks = ctx.get_poison_stacks(enemy_idx);
        let convertible = (poison_stacks / ctx.battle_rules().param_i32(808, Self::POISON_PER_MARK)) * ctx.battle_rules().param_i32(808, Self::POISON_PER_MARK);
        if convertible <= 0 {
            return;
        }
        // 成对转化：只扣减可配对的层数，余数保留为中毒状态。
        let consumed = ctx.consume_status_stacks(enemy_idx, StatusType::Poison, convertible);
        let marks = consumed / ctx.battle_rules().param_i32(808, Self::POISON_PER_MARK);
        if marks <= 0 {
            return;
        }
        ctx.add_mark(enemy_idx, MarkType::Poison, marks);
        ctx.add_log(format!(
            "    [蚀刻] 敌方 {} 层中毒转化为 {} 层中毒印记（剩余中毒 {} 层）",
            consumed,
            marks,
            ctx.get_poison_stacks(enemy_idx)
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_pet(name: &str) -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        }
    }

    fn make_state() -> BattleState {
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("裘卡")],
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

    fn run_turn_end(state: &mut BattleState) {
        let t = ShiKeTrait;
        let mut ctx = EngineContext::new_status(state, 0);
        t.on_turn_end(&mut ctx, 0);
    }

    #[test]
    fn three_poison_converts_one_mark_and_keeps_remainder() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Poison, 3);
        run_turn_end(&mut state);
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 1, "3 层中毒 → 1 层印记");
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            1,
            "余数 1 层中毒保留"
        );
    }

    #[test]
    fn even_poison_converts_without_remainder() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Poison, 4);
        run_turn_end(&mut state);
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 2, "4 层中毒 → 2 层印记");
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            0,
            "无余数时中毒清空"
        );
    }

    #[test]
    fn single_poison_is_not_converted() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Poison, 1);
        run_turn_end(&mut state);
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 0, "1 层不足配对，不转化");
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            1,
            "中毒层数原样保留"
        );
    }

    #[test]
    fn conversion_is_additive_with_existing_marks() {
        let mut state = make_state();
        state.sides[1].add_mark(MarkType::Poison, 2);
        state.sides[1].current_pet_mut().add_status(StatusType::Poison, 4);
        run_turn_end(&mut state);
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 4, "既有 2 + 转化 2 = 4");
    }

    #[test]
    fn no_poison_noop() {
        let mut state = make_state();
        run_turn_end(&mut state);
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 0);
    }
}
