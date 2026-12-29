use crate::abilities::r#trait::Trait;
use crate::models::pet_battle_state::PetBattleState;

/// 囤积 — 每有 1 能量，双防 +10%（线性缩放，0~10 能量对应 0~+100%）。
///
/// 与"保守派"同通道（getConditionalStatBonus），区别为线性缩放 vs 二元触发。
/// 能量变化后双防实时跟随（toPetStats 每次查询时按当前 energy 计算）。
pub struct TunJiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TunJiTrait);

impl TunJiTrait {
    /// 每点能量的双防加成比例：+10%。
        const DEFENSE_BONUS_PER_ENERGY: f64 = 0.10;
}

impl Trait for TunJiTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        // (trait condition)
        if stat != "defense" {
            return 0.0;
        }

        // 每 1 能量 +10%，线性缩放
        pet.energy as f64 * self.bound_rules().param_f64(224, Self::DEFENSE_BONUS_PER_ENERGY)
    }

    fn get_passive_bonus_label(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        let bonus = self.get_conditional_stat_bonus(pet, "defense");
        if bonus > 0.0 {
            let percent = (bonus * 100.0).round() as i32;
            Some(format!("双防+{}%", percent))
        } else {
            None
        }
    }
}
