use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 构装契约者 — 敌方魔力值剩余1点时，双防+50%。
pub struct GouZhuangQiYueZheTrait;
impl Trait for GouZhuangQiYueZheTrait {
    fn get_conditional_stat_bonus_with_state(&self, state: &BattleState, _side_idx: usize, _pet: &PetBattleState, stat: &str) -> f64 {
        if stat == "defense" && state.sides[1 - _side_idx].lives <= 1 { 0.5 } else { 0.0 }
    }
}