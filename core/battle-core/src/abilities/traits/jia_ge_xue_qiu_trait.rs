use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 加个雪球 — 使敌方获得冻结时，也会使其获得 2 层冻结（官方文本）。
///
/// 触发通道：`on_opponent_status_applied`（引擎在状态施加后按差分通知，
/// 本钩子内再施加的状态不会被同一次通知重复观察到，无递归风险）。
pub struct JiaGeXueQiuTrait;

impl JiaGeXueQiuTrait {
    /// 额外附加的冻结层数。
    pub const EXTRA_FREEZE: i32 = 2;
}

impl Trait for JiaGeXueQiuTrait {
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
        let opponent_idx = ctx.opponent_index(my_side_idx);
        if ctx.get_current_hp(opponent_idx) <= 0 {
            return;
        }
        ctx.add_status(opponent_idx, StatusType::Freeze, ctx.battle_rules().param_i32(534, Self::EXTRA_FREEZE));
        ctx.add_log(format!(
            "    [加个雪球] 敌方获得冻结，额外追加 {} 层冻结",
            ctx.battle_rules().param_i32(534, Self::EXTRA_FREEZE)
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn adds_two_freeze_on_freeze_applied() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            JiaGeXueQiuTrait.on_opponent_status_applied(&mut ctx, 0, StatusType::Freeze, 1);
        }
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Freeze),
            2
        );
    }

    #[test]
    fn ignores_non_freeze_status() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            JiaGeXueQiuTrait.on_opponent_status_applied(&mut ctx, 0, StatusType::Poison, 1);
        }
        assert_eq!(
            state.sides[1].current_pet().status_stacks(StatusType::Freeze),
            0
        );
    }
}
