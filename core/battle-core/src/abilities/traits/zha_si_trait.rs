use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 诈死 — 自己阵亡时少损失 1 点魔力（最后一命同样生效）。
///
/// 通过 [getLifeLossReductionOnFaint] 在 [FaintHandler] 扣 lives 之前返回 1，
/// 使实际扣减量恒为 0（含 lives==1 时，不会因该次阵亡判负）。
/// ADR-571 续修实证（375124 T24）：side1 仅剩 1 命时丢丢阵亡，观测对局继续
/// 打到 T28（换上冬眠），证明最后一命同样减免；旧实现 `lives <= 1` 守卫
/// 会让引擎在 T24 提前判负。
pub struct ZhaSiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhaSiTrait);

impl Trait for ZhaSiTrait {
    crate::balance::bind_handler!();
    fn get_life_loss_reduction_on_faint(&self, _state: &BattleState, _side_idx: usize) -> i32 {
        self.bound_rules().param_i32(737, 1)
    }
}
