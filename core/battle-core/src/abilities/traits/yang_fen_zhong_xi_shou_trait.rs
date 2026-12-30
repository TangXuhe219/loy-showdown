use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 养分重吸收 — 回合末无条件自身 +3 能量（上限 10）。
///
/// 通知型特性：引擎在回合末调用本钩子。
/// 实际实现效果：
/// - 触发时机：回合末（2.5），无条件被动触发
/// - 效果：自身 +3 能量（上限 10，gain_energy 内部自动 clamp）
/// - 阵亡约束：持有方阵亡由引擎层过滤（_phaseTurnEnd 中跳过 fainted/skipToEnd 方）
pub struct YangFenZhongXiShouTrait;

impl YangFenZhongXiShouTrait {
    /// 每回合回复的能量值。
    pub const ENERGY_GAIN: i32 = 3;
}

impl Trait for YangFenZhongXiShouTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, _side_idx: usize) {
        // 直接回复能量，gain_energy 内部自动 clamp 到 energyCap。
        // 引擎层已保证持有方存活（_phaseTurnEnd 中跳过 fainted/skipToEnd 方），
        // 因此无需额外阵亡检查。
        ctx.gain_energy(_side_idx, ctx.battle_rules().param_i32(829, Self::ENERGY_GAIN));
    }
}
