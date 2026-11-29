use crate::abilities::r#trait::Trait;
use crate::models::pet_battle_state::PetBattleState;

/// 张弛有度 — 周末双攻+40%，其他时间双防+40%。
pub struct ZhangChiYouDuTrait;
impl Trait for ZhangChiYouDuTrait {
    fn get_conditional_stat_bonus(&self, _pet: &PetBattleState, stat: &str) -> f64 {
        if stat == "attack" { 0.4 } else if stat == "defense" { 0.4 } else { 0.0 }
    }
}