//! 身份锚点（勿以拼音文件名猜特性名）：官方名「高吹雪」。
//! 来源：S5 爆料图鉴·豆粒鹅家族（刨雪鹅），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §8）。
//! 官方文本：「使敌方获得10层冻结后，天气变为暴风雪，持续5回合。（最多触发1次）」
//!
//! 实现（ADR-202 B1）：`on_opponent_status_applied` 监听敌方获得冻结，
//! 冻结层数累计达 10 层时一次性 `set_weather(Snow, 5)`。**暴风雪 = 雪天
//! （Weather::Snow）**：定稿附录A 用户判定 + 引擎 `Weather::Snow` 文本
//! 「场上精灵每回合获得 2 层冻结」与「环天顶弧」交互前提吻合
//! （DBT-ENGINE-028 暴风雪=雪天由引擎行为旁证）。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;
use crate::models::battle_state::Weather;

pub struct GaoChuiXueTrait;

impl GaoChuiXueTrait {
    /// 一次性触发标记 key。
    pub const BUFF_KEY: &'static str = "高吹雪";
    /// 冻结层数阈值。
    pub const FREEZE_THRESHOLD: i32 = 10;
    /// 天气持续回合。
    pub const WEATHER_TURNS: i32 = 5;
}

impl Trait for GaoChuiXueTrait {
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_opponent_status_applied(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        status_type: StatusType,
        _stacks: i32,
    ) {
        if status_type != StatusType::Freeze {
            return;
        }
        // 最多触发1次。
        if ctx.get_trait_buff_stacks(my_side_idx, Self::BUFF_KEY) > 0 {
            return;
        }
        let opponent_idx = ctx.opponent_index(my_side_idx);
        if ctx.get_freeze_stacks(opponent_idx) < ctx.battle_rules().param_i32(520, Self::FREEZE_THRESHOLD) {
            return;
        }
        ctx.add_trait_buff(my_side_idx, Self::BUFF_KEY, 1);
        ctx.set_weather(Weather::Snow, ctx.battle_rules().param_i32(521, Self::WEATHER_TURNS));
        ctx.add_log(format!(
            "  [高吹雪] 敌方冻结达{}层 → 天气变为暴风雪（雪天），持续{}回合",
            ctx.battle_rules().param_i32(520, Self::FREEZE_THRESHOLD),
            ctx.battle_rules().param_i32(521, Self::WEATHER_TURNS)
        ));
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
            // 靶子用 normal 系：冰系精灵免疫冻结（is_immune_to_status），无法叠层触发。
            types: vec![if name == "靶子" { "normal" } else { "ice" }.to_string()],
            level: 60,
            trait_name: Some("高吹雪".to_string()),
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
                    pets: vec![PetBattleState::new(spec("刨雪鹅"), 0, 100, 10, 10)],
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
    fn ten_freeze_stacks_turn_on_snow_once() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Freeze, 10);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            GaoChuiXueTrait.on_opponent_status_applied(&mut ctx, 0, StatusType::Freeze, 10);
        }
        assert_eq!(state.weather, Weather::Snow);
        assert_eq!(state.weather_turns, GaoChuiXueTrait::WEATHER_TURNS);
        {
            // 二次触发被一次性闸拦下：手动改短剩余回合后再触发，不应被刷新。
            state.weather_turns = 2;
            let mut ctx = EngineContext::new_status(&mut state, 0);
            GaoChuiXueTrait.on_opponent_status_applied(&mut ctx, 0, StatusType::Freeze, 2);
        }
        assert_eq!(state.weather_turns, 2, "最多触发1次，不刷新天气");
    }

    #[test]
    fn below_threshold_no_weather() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Freeze, 9);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            GaoChuiXueTrait.on_opponent_status_applied(&mut ctx, 0, StatusType::Freeze, 5);
            assert_eq!(state.weather, Weather::None, "未达10层不变天");
        }
    }

    #[test]
    fn non_freeze_status_ignored() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Poison, 12);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            GaoChuiXueTrait.on_opponent_status_applied(&mut ctx, 0, StatusType::Poison, 12);
            assert_eq!(state.weather, Weather::None);
        }
    }
}
