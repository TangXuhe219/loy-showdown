use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 倾轧 — 携带的技能受能耗变化效果的影响翻倍。
///
/// 纯查询型：getEnergyCostChangeMultiplier 返回 2.0。
pub struct QingYaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub QingYaTrait);

impl Trait for QingYaTrait {
    crate::balance::bind_handler!();
    fn get_energy_cost_change_multiplier(&self, _state: &BattleState, _side_idx: usize) -> f64 {
        self.bound_rules().param_f64(66, 2.0)
    }
}
