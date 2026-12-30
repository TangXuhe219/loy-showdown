//! 身份锚点（勿以拼音文件名猜特性名）：官方名「抓到你了」，雪影冰灵（pet 144
//! 首领化形态）首领化形态特性。
use crate::abilities::r#trait::{EntryType, Trait};
use crate::abilities::traits::zhuo_mi_cang_trait::ZhuoMiCangTrait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 抓到你了：首领化形态特性，官方文本拆两条（用户 2026-10-13）：
/// 1. **附加冻结**：自己入场时敌方获得 2 层冻结（onSwitchIn，含首领化
///    「算作上场」触发点——引擎 resonance_phase_resolver/battle_engine 恢复
///    路径的成功点统一补 on_switch_in(Active)，ADR-108 P0-2）；
/// 2. **敌方被冻结时使其能耗增加**：使敌方获得冻结时敌方全技能能耗+1
///    （事件触发制/来源闸/不存续——与「捉迷藏」同语义，复用其实现）。
///
/// 注意：入场挂冻结是**持有者方特性直接施加**，伴随一次能耗 +1（用户口径
/// 「技能或特性使其获得冻结」均触发）；该施加不经 with_status_callback 差分，
/// 故在本钩子内显式调用，勿双重触发。
pub struct ZhuaDaoNiLeTrait;

impl ZhuaDaoNiLeTrait {
    /// 入场施加的冻结层数（官方描述「敌方获得2层冻结」）。
    pub const ENTRY_FREEZE_STACKS: i32 = 2;
}

impl Trait for ZhuaDaoNiLeTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let opponent_idx = ctx.opponent_index(side_idx);
        if ctx.get_current_hp(opponent_idx) <= 0 {
            return;
        }
        ctx.add_status(opponent_idx, StatusType::Freeze, ctx.battle_rules().param_i32(840, Self::ENTRY_FREEZE_STACKS));
        // 特性施加的冻结伴随一次能耗 +1（不走差分通知，显式触发防双计）
        ZhuoMiCangTrait::apply_freeze_cost(ctx, side_idx);
    }

    fn on_opponent_status_applied(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        status_type: StatusType,
        _stacks: i32,
    ) {
        // 技能路径挂冻结 → 同「捉迷藏」语义 +1（不按层数叠加）
        if status_type != StatusType::Freeze {
            return;
        }
        ZhuoMiCangTrait::apply_freeze_cost(ctx, my_side_idx);
    }
}
