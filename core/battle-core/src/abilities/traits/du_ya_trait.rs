use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 毒牙 ?敌方获得中毒时，额外追加 2 层中?///
/// 通知型特性：引擎在敌方获得状态时调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际层数追加逻辑?
pub struct DuYaTrait;

impl DuYaTrait {
    /// 额外追加的中毒层?
    pub const EXTRA_STACKS: i32 = 2;
}

impl Trait for DuYaTrait {
    fn on_opponent_status_applied(&self, ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        status_type: StatusType,
        _stacks: i32,
    ) {
        // 仅中毒触发
        if status_type != StatusType::Poison {
            return;
        }

        let opponent_idx = ctx.opponent_index(my_side_idx);

        // 防守方阵亡则不追加
        if ctx.get_current_hp(opponent_idx) <= 0 {
            return;
        }

        // 额外追加 2 层中毒
        let stacks = ctx.battle_rules().param_i32(507, Self::EXTRA_STACKS);
        ctx.add_status(opponent_idx, StatusType::Poison, stacks);
    }
}
