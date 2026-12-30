use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 保守派 — 总技能能耗 < 4 时，双防 +80%（条件型被动）。
///
/// 当前携带面逐槽按有效能耗计算，聚能、额外授予和空槽不计。
pub struct BaoShouPaiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BaoShouPaiTrait);

impl BaoShouPaiTrait {
    /// 双防加成倍率（0.8 = +80%）。
        const DEFENSE_BONUS_RATE: f64 = 0.8;

    /// 总能耗阈值（"小于"此值时触发，即 < 4）。
        const TOTAL_ENERGY_THRESHOLD: i32 = 4;
}

impl Trait for BaoShouPaiTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus_with_state(&self, state: &BattleState, side: usize, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "defense" { return 0.0; }
        let face = pet.carried_skills_override.as_deref().unwrap_or(&pet.spec.skills);
        crate::engine::legal_action_generator::PREVIEW_COST_ENGINE.with(|engine| {
            let mut total = 0;
            for (i, skill) in face.iter().enumerate() {
                if skill.is_common || pet.vacant_morph(i) { continue; }
                total += crate::engine::SkillPhaseResolver::preview_effective_energy_cost(state, engine, side, i);
                if total >= self.bound_rules().param_i32(469, Self::TOTAL_ENERGY_THRESHOLD) { return 0.0; }
            }
            self.bound_rules().param_f64(127, Self::DEFENSE_BONUS_RATE)
        })
    }

    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        if self.get_conditional_stat_bonus_with_state(_state, _side_idx, pet, "defense") > 0.0 {
            Some(format!("双防+{}%", ((self.bound_rules().param_f64(127, Self::DEFENSE_BONUS_RATE)) * 100.0).round() as i64))
        } else {
            None
        }
    }
}
