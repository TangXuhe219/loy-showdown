use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 拉拉队长 — 萌化状态下再获得萌化时，解除萌化（拦截型特性）。
///
/// 官方文本：「若自己在萌化状态下再获得萌化会解除萌化。」
/// 拦截语义（对齐参考端 `onBeforeMoeGain`）：已萌化（moe_stacks > 0）时返回 true
/// 阻止本次新萌化（**解除动作由消费侧执行**——`EffectContext::add_moe_stacks`
/// 在 intercepted 分支清零层数，本钩子保持只读）；未萌化时返回 false 正常施加。
pub struct LaLaDuiZhangTrait;

impl Trait for LaLaDuiZhangTrait {
    fn on_before_moe_gain(
        &self,
        state: &BattleState,
        side_idx: usize,
        _incoming_stacks: i32,
    ) -> bool {
        state.sides[side_idx].current_pet().moe_stacks > 0
    }
}