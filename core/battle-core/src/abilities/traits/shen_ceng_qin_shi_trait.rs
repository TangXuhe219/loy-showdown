//! 身份锚点（勿以拼音文件名猜特性名）：官方名「深层侵蚀」。
//! 来源：种子库 `traits` 300071（uid=179ef5dffb219f65，琉璃君主）。
//! 官方文本：「使用技能后，敌方获得中毒，获得层数等于中毒印记层数的2倍。」
//!
//! 实现（ADR-304 · 直读语义，待实机验证 [TODO·DBT-ENGINE-041]）：
//! - 触发 = holder 使用任意技能（`on_self_skill_used`，ADR-202 全类别广播）；
//! - 效果 = 读**敌方 side 级中毒印记**层数（`MarkType::Poison`，印记是队伍级），
//!   给敌方当前出战精灵写**中毒状态**层数 = 印记层数 × 2（印记 0 层 → 不施加）；
//! - 印记与状态双轨独立结算（回合末 apply_poison_damage 各自 tick），互不覆盖。
//! - 直读歧义 [TODO]：①「中毒印记」是否含敌方中毒**状态**层数（现只读印记，
//!   状态不折算）；②施加是否受常规上限约束（走 `apply_status_checked` 统一闸）。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

pub struct ShenCengQinShiTrait;

impl ShenCengQinShiTrait {
    /// 特性展示名。
    pub const TRAIT_NAME: &'static str = "深层侵蚀";
}

impl Trait for ShenCengQinShiTrait {
    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let opp = 1 - side_idx;
        let mark_stacks = ctx.get_mark_stacks(opp, MarkType::Poison);
        let stacks = mark_stacks * ctx.battle_rules().param_i32(274, 2);
        if stacks <= 0 {
            return;
        }
        ctx.add_status(opp, StatusType::Poison, stacks);
        ctx.add_log(format!("  [{}] {} 使用技能：{} 获得中毒 {} 层（中毒印记 {}×{v0}）",
            Self::TRAIT_NAME,
            ctx.get_current_pet_name(side_idx).unwrap_or_default(),
            ctx.get_current_pet_name(opp).unwrap_or_default(),
            stacks,
            mark_stacks,
                v0 = ctx.battle_rules().param_i32(274, 2)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["water".to_string()],
            trait_name: Some("深层侵蚀".to_string()),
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
                    pets: vec![PetBattleState::new(spec("琉璃君主"), 0, 100, 10, 10)],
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

    #[test]
    fn poison_marks_double_into_status() {
        let mut state = make_state();
        // 敌方 side 预置 3 层中毒印记
        state.sides[1].add_mark(MarkType::Poison, 3);
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ShenCengQinShiTrait.on_self_skill_used(&mut ctx, 0, &skill_stub());
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Poison),
            6,
            "中毒状态 = 印记 3 × 2"
        );
    }

    #[test]
    fn zero_marks_noop() {
        let mut state = make_state();
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ShenCengQinShiTrait.on_self_skill_used(&mut ctx, 0, &skill_stub());
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Poison), 0);
    }

    #[test]
    fn mark_and_status_settle_independently() {
        // 印记层不受施加影响（双轨：印记管印记 tick、状态管状态 tick）
        let mut state = make_state();
        state.sides[1].add_mark(MarkType::Poison, 2);
        let mut ctx = EngineContext::new_status(&mut state, 0);
        ShenCengQinShiTrait.on_self_skill_used(&mut ctx, 0, &skill_stub());
        assert_eq!(state.sides[1].stacks_of(MarkType::Poison), 2, "印记层数不变");
    }

    fn skill_stub() -> BattleSkillSpec {
        BattleSkillSpec {
            id: "任意".to_string(),
            name: "任意".to_string(),
            power: 0,
            r#type: "water".to_string(),
            category: "status".to_string(),
            energy_cost: 1,
            ..Default::default()
        }
    }
}
