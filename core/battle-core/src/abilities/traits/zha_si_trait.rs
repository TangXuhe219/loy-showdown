use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 诈死 — 自己阵亡时少损失 1 点魔力（非最后一命时生效）。
///
/// 通过 [getLifeLossReductionOnFaint] 在 [FaintHandler] 扣 lives 之前返回 1，
/// 使实际扣减量为 0。最后一命时返回 0，正常扣减判负。
pub struct ZhaSiTrait;

impl Trait for ZhaSiTrait {
    fn get_life_loss_reduction_on_faint(&self, state: &BattleState, side_idx: usize) -> i32 {
        // 最后一命不生效：lives == 1 时若再扣即判负
        let lives = state.sides[side_idx].lives;
        if lives <= 1 {
            return 0;
        }
        // 非最后一命：少损失 1 点魔力（即不扣）
        1
    }
}