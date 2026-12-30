//! 身份锚点（勿以拼音文件名猜特性名）：官方名「环天顶弧」。
//! 来源：S5 爆料图鉴·鲸羽家族（圆环鲸羽），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §7）。
//! 官方文本：「在场时，若天气为暴风雪，回合结束敌方不会获得冻结，而是获得3层星陨印记。」
//!
//! 实现（ADR-202 B3）：雪天（暴风雪=Weather::Snow，引擎「每回合 +2 冻结」与
//! 本前提吻合）回合末冻结结算处（`turn_end_phase_resolver::apply_side_weather`）
//! 挂替换钩子——钩子从**持有者侧**查询（trait_of），改写落在**对方侧**
//! （「敌方不会获得冻结」）：不施加冻结，改为该侧 +3 层星陨印记。
//! 「回合结束敌方」按当前在场精灵计（场下不结算天气 tick，引擎既有口径）。
use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

pub struct HuanTianDingGuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HuanTianDingGuTrait);

impl HuanTianDingGuTrait {
    /// 敌方获得的星陨层数。
    pub const METEOR_STACKS: i32 = 3;
}

impl Trait for HuanTianDingGuTrait {
    crate::balance::bind_handler!();
    fn turn_end_snow_replacement_mark_stacks(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Option<i32> {
        Some(self.bound_rules().param_i32(530, Self::METEOR_STACKS))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 查询恒返回 3 层（在场判定由 TraitAwareHooks 的 trait_of 承担）。
    #[test]
    fn always_replaces_with_three_meteor_stacks() {
        let state = BattleState::default();
        assert_eq!(
            HuanTianDingGuTrait.turn_end_snow_replacement_mark_stacks(&state, 0),
            Some(3)
        );
    }
}
