use crate::abilities::r#trait::Trait;
use crate::models::pet_battle_state::PetBattleState;

/// 张弛有度 — 周末双攻+40%，其他时间双防+40%。
pub struct ZhangChiYouDuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhangChiYouDuTrait);
impl Trait for ZhangChiYouDuTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus_with_state(
        &self, state: &crate::models::battle_state::BattleState, _: usize,
        _: &PetBattleState, stat: &str,
    ) -> f64 {
        let boosted = if state.kingdom_weekend { "attack" } else { "defense" };
        if stat == boosted { self.bound_rules().param_f64(123, 0.4) } else { 0.0 }
    }
}
