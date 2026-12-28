use crate::abilities::r#trait::Trait;
use crate::models::battle_state::{BattleState, Weather};
use crate::models::pet_battle_state::PetBattleState;
/// 流沙统治者 — 沙暴天气下速度+50。
pub struct LiuShaTongZhiZheTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LiuShaTongZhiZheTrait);
impl Trait for LiuShaTongZhiZheTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        // Dart 对齐：沙暴天气下速度 +50（固定值，非百分比）。
        // 本通道为倍率语义（spd = base_speed × (1 + bonus)），
        // 故换算为 50/base_speed，最终速度 = base_speed + 50；
        // speed.max(1) 兜底避免基础速度为 0 时除零。
        if stat == "speed" && state.weather == Weather::Sandstorm {
            self.bound_rules().param_f64(176, 50.0) / pet.spec.stats.speed.max(1) as f64
        } else {
            0.0
        }
    }
}
