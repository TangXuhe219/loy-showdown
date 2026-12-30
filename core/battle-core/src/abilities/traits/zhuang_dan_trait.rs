use crate::abilities::r#trait::Trait;
use crate::models::pet_battle_state::PetBattleState;

/// 壮胆 — 队伍存在虫系精灵（队友，不含自己）时，自己双攻 +50%。
///
/// 与"保守派"/"囤积"同通道（getConditionalStatBonus），区别为判定来源：
/// 读自身 teammateTypes（队伍组成，不含自己）。
/// 队伍组成静态，teammateTypes 在 battle_state_mapper 初始化时一次性填充。
pub struct ZhuangDanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhuangDanTrait);

impl ZhuangDanTrait {
    /// 双攻加成倍率（0.5 = +50%）。
        const ATTACK_BONUS_RATE: f64 = 0.5;
}

impl Trait for ZhuangDanTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        // (trait condition)
        if stat != "attack" {
            return 0.0;
        }

        // (trait condition)
        if pet.teammate_types.contains("bug") {
            self.bound_rules().param_f64(238, Self::ATTACK_BONUS_RATE)
        } else {
            0.0
        }
    }

    fn get_passive_bonus_label(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        if self.get_conditional_stat_bonus(pet, "attack") > 0.0 {
            Some(format!("双攻+{}%", ((self.bound_rules().param_f64(238, Self::ATTACK_BONUS_RATE)) * 100.0).round() as i64))
        } else {
            None
        }
    }
}
