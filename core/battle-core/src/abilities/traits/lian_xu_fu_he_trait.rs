use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 连续负荷 — 技能迸发效果延长1回合。
///
/// 官方文本：「自己技能的迸发效果延长1回合。」
/// 纯标记型（对齐参考端）：入场写 `trait_buffs['连续负荷'] = 1`；
/// 引擎在迸发判定处读取（`skill_phase_resolver` 迸发段：`burst_extend`），
/// 窗口由「入场回合 ≤ 当前回合 ≤ 入场回合 + 延长」放宽 1 回合。
/// 标记随换人 `clear_trait_buffs` 清除（非永久），重新入场重新写入。
pub struct LianXuFuHeTrait;

impl LianXuFuHeTrait {
    /// trait_buffs 标记 key。
    pub const BUFF_KEY: &'static str = "连续负荷";
}

impl Trait for LianXuFuHeTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, 1);
    }
}