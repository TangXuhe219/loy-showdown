use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 付给恶魔的赎价 — 击败敌方时敌方额外损失1魔力；被击败时自己额外损失1魔力。
pub struct FuGeiEMoDeShuJiaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub FuGeiEMoDeShuJiaTrait);

impl Trait for FuGeiEMoDeShuJiaTrait {
    crate::balance::bind_handler!();
    /// 被击败时自己额外损失 1 点魔力（场景B）。
    ///
    /// 返回负值 = 额外损失（FaintHandler 公式：actualLoss = (1 - reduction).clamp(0, 999)）。
    /// 与"飓风"一致：无条件返回 -1，lives == 1（最后一命）时仍生效。
    fn get_life_loss_reduction_on_faint(&self, _state: &BattleState, _side_idx: usize) -> i32 {
        -self.bound_rules().param_i32(617, 1)
    }

    /// 击败敌方时敌方额外损失 1 点魔力（场景A）。
    ///
    /// 返回正值 = 额外损失（FaintHandler 公式：actualLoss = (1 - reduction + extraLoss).clamp(0, 999)）。
    /// 无条件返回 1；引擎已保证仅在 mainSkill/counterAttack 致死且击杀方未阵亡时调用。
    fn get_opponent_life_loss_extra_on_faint(
        &self,
        _state: &BattleState,
        _killer_idx: usize,
        _fainted_idx: usize,
        _source: DamageSource,
    ) -> i32 {
        self.bound_rules().param_i32(618, 1)
    }
}
