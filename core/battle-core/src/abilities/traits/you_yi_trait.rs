use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 游弋 — 蓄力时可使用任一携带技能，且获得双防+100%。
///
/// 查询型特性：引擎在蓄力状态时查询本钩子。
pub struct YouYiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YouYiTrait);

impl Trait for YouYiTrait {
    crate::balance::bind_handler!();
    fn can_use_any_skill_while_charging(&self, _state: &BattleState, _side_idx: usize) -> bool {
        true
    }

    fn get_conditional_stat_bonus(&self, _pet: &PetBattleState, stat: &str) -> f64 {
        if _pet.charging_skill_index.is_some() && stat == "defense" { self.bound_rules().param_f64(133, 1.0) } else { 0.0 }
    }
}
