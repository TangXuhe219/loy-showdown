//! 「本场战斗首次使用的技能获得迅捷」共用落地（起飞加速 / 相争）。
//!
//! 官方文本（seed.db `traits.description`）：
//! - 起飞加速（200093）：本场战斗首次使用的技能获得迅捷。
//! - 相争（280029）：本场战斗首次使用的技能获得迅捷。拥有迅捷效果的技能先手+1。
//!
//! 实际实现效果（用户 2026-11-07 口径）：
//! - **首次用过后**永久带迅捷——不是换入当回合自动释放，而是该技能名从此刻起写入
//!   `PetBattleState::permanent_swift_skill_names`（整场技能身份层，换人下场不清），
//!   此后每次主动换人入场都由 `check_swift` 自动释放（可多次，释放不清除）。
//! - 「首次」判定 = 该集合**非空**（不用 traitBuffs 标记）：这样两条特性共用同一
//!   战斗级事实——同一只精灵先以「起飞加速」用技、再首领化成「相争」时**不会二次授予**
//!   （官方文本同为「本场战斗首次使用的技能」，是战斗级事件而非特性级）。
//!
//! 背景（群友报障「高脚鹬首领化没法迅捷风隐」，2026-11-07）：旧实现把这两条特性
//! 写成「先手+1」（相争更是无条件常驻 +1），完全没接迅捷通道；风隐 `is_swift=false`
//! 只能靠特性授予，因此永远进不了换入自动释放。

use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 首次使用技能时授予该技能**永久**迅捷。
///
/// 返回 `true` = 本次调用完成了授予（本场首次）；`false` = 已授予过（跳过）。
pub fn grant_permanent_swift_on_first_use(
    ctx: &mut dyn EffectContext,
    side_idx: usize,
    skill: &BattleSkillSpec,
    source_name: &str,
) -> bool {
    if ctx.has_permanent_swift_grant(side_idx) {
        return false;
    }
    ctx.set_skill_permanent_swift_granted(side_idx, &skill.name);
    ctx.add_log(format!(
        "    [{source_name}] 本场首次使用的技能「{}」永久获得迅捷",
        skill.name
    ));
    true
}
