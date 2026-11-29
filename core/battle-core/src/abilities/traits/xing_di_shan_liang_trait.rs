use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 星地善良 — 回合结束时，若场上的己方精灵能量等于 0，持有本特性的场下精灵立即替换上场。
///
/// 官方文本：「回合结束时，若场上的己方精灵能量等于0，自己立即替换此精灵。」
/// 触发链：`AbilityHooks::check_bench_switch_in_at_turn_end`（遍历场下存活精灵）
/// → 本钩子判条件 → `TurnEndPhaseResolver::apply_bench_switch_in` 执行**强制换人**
/// （faint 入场语义：不触发 onSwitchOut/主动入场，新精灵本回合剩余阶段跳过）。
pub struct XingDiShanLiangTrait;

impl Trait for XingDiShanLiangTrait {
    fn should_switch_in_at_turn_end(
        &self,
        state: &BattleState,
        side_idx: usize,
        _pet_idx: usize,
    ) -> bool {
        state.sides[side_idx].current_pet().energy == 0
    }
}