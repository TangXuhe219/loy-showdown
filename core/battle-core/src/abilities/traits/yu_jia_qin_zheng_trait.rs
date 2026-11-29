use crate::abilities::r#trait::Trait;

/// 御驾亲征 — 首领化形态特性。场下累积与渗透相同，额外阵亡时多扣3魔力
/// （官方文本「力竭时扣除4魔力」⇒ reduction = -3，actual_loss = 1-(-3) = 4；
/// 2026-10-07 用户口径核对修正：旧实现返回 0 = 只扣 1 命，与官方文本不符）。
pub struct YuJiaQinZhengTrait;

impl Trait for YuJiaQinZhengTrait {
    fn get_life_loss_reduction_on_faint(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
    ) -> i32 {
        -3
    }
}