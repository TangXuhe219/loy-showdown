use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 古啦多家族共用的毒牙。显式选择 S2 规则时，施毒改为降低物攻和速度。
/// 默认路径保留 Loy 的追加中毒行为，历史对局不自动切换。
pub struct DuYaTrait;

impl DuYaTrait {
    /// 兼容路径追加的中毒层数。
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

        let rules = ctx.battle_rules();
        if let Some((attack, speed)) = rules.poison_fang_debuff() {
            ctx.apply_buff(opponent_idx, "attack", -attack);
            ctx.apply_buff(opponent_idx, "speed", -speed);
        } else {
            let stacks = rules.param_i32(507, Self::EXTRA_STACKS);
            ctx.add_status(opponent_idx, StatusType::Poison, stacks);
        }
    }
}
