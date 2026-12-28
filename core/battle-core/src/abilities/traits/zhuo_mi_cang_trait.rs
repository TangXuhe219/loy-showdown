//! 身份锚点（勿以拼音文件名猜特性名）：官方名「捉迷藏」，种子库 trait_uid=3007be5247bedd95。
//! 载体：雪影娃娃（pet 144 基础形态）。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 捉迷藏：使敌方获得冻结时，使其全技能能耗+1（可叠加）。
///
/// 通知型：onOpponentStatusApplied 监听冻结（ADR-108 P0-1 实装）。
/// 口径（用户 2026-10-13 三轮裁定）：
/// - **事件触发制**：每次**使敌方获得冻结**（施加事件）触发一次固定 +1，
///   不按冻结层数叠加（一次挂 2 层也只 +1）；
/// - **来源闸**：仅本方（持有者方）技能/特性直接施加的冻结触发——由引擎
///   `with_status_callback` 的施法方闸保证（天气施加不在包裹段内、受方自挂
///   被闸过滤），本钩子收到通知即视为持有者方施加；
/// - **不存续**：回合末清零、换下场清零（引擎字段生命周期负责，本特性零状态）；
///   冻结层数自身的存续是冻结机制规则（换人不清），与特性无关。
pub struct ZhuoMiCangTrait;

impl ZhuoMiCangTrait {
    /// 每次施加事件的固定能耗增量（官方描述「全技能能耗+1」）。
    pub const COST_DELTA: i32 = 1;

    /// 冻结触发能耗 +1 的共用逻辑（「抓到你了」技能路径同语义复用）。
    pub fn apply_freeze_cost(ctx: &mut dyn EffectContext, my_side_idx: usize) {
        let opponent_idx = ctx.opponent_index(my_side_idx);
        if ctx.get_current_hp(opponent_idx) <= 0 {
            return;
        }
        ctx.add_freeze_energy_cost(opponent_idx, ctx.battle_rules().param_i32(842, Self::COST_DELTA));
        ctx.add_log(format!(
            "  〔捉迷藏〕敌方获得冻结，敌方全技能能耗+{}（本回合）",
            ctx.battle_rules().param_i32(842, Self::COST_DELTA)
        ));
    }
}

impl Trait for ZhuoMiCangTrait {
    fn on_opponent_status_applied(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        status_type: StatusType,
        _stacks: i32,
    ) {
        // 仅冻结触发（stacks 不入倍率：不按层数叠加）
        if status_type != StatusType::Freeze {
            return;
        }
        Self::apply_freeze_cost(ctx, my_side_idx);
    }
}
