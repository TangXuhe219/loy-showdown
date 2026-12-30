use crate::abilities::r#trait::Trait;
use crate::models::battle_state::{BattleState, Weather};
use crate::models::pet_battle_state::PetBattleState;

/// 得寸进尺 — 天气为雨天，或处于其他水系环境中时，获得双攻 +100%。
///
/// 官方文本（图鉴）：`天气为雨天，或处于其他水系环境中时，获得双攻+100%。`
/// 条件型被动：由 [Trait::get_conditional_stat_bonus_with_state] 实时查询（无触发逻辑、
/// 不依赖 traitBuffs，天气变化即时生效）。仅 `attack` 通道返回加成——引擎
/// `effective_stats` 的 attack 通道同时作用于物攻与魔攻（= 双攻 +100%）。
///
/// 2026-10-20（F-150 用户口径）：此前为**白板桩**（恒返回 0.0）——实机雨天回旋踢伤害
/// 高于模型可达区间即此（特性注册了但加成从未生效）。
///
/// 边界：`其他水系环境` 暂无战场字段承载（BattleState 无 environment/terrain），
/// 仅按 `Weather::Rain` 判定；后续若加环境字段，在此一并接入（DBT 登记）。
pub struct DeCunJinChiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DeCunJinChiTrait);

impl DeCunJinChiTrait {
    /// 雨天/水系环境下的双攻加成倍率（1.0 = +100%）。
    pub const RAIN_ATTACK_BONUS: f64 = 1.0;
}

impl Trait for DeCunJinChiTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        _side_idx: usize,
        _pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "attack" {
            return 0.0;
        }
        if state.weather != Weather::Rain {
            return 0.0;
        }
        self.bound_rules().param_f64(139, Self::RAIN_ATTACK_BONUS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rain_grants_double_attack_only() {
        let mut state = BattleState::default();
        state.weather = Weather::Rain;
        let pet = PetBattleState::default();
        assert!((DeCunJinChiTrait.get_conditional_stat_bonus_with_state(&state, 0, &pet, "attack") - 1.0).abs() < 1e-9);
        // 非 attack 通道无加成（物攻/魔攻由 attack 通道统一承担，防重复计）
        assert_eq!(DeCunJinChiTrait.get_conditional_stat_bonus_with_state(&state, 0, &pet, "defense"), 0.0);
        assert_eq!(DeCunJinChiTrait.get_conditional_stat_bonus_with_state(&state, 0, &pet, "speed"), 0.0);
    }

    #[test]
    fn no_rain_no_bonus() {
        let mut state = BattleState::default();
        state.weather = Weather::None;
        let pet = PetBattleState::default();
        assert_eq!(DeCunJinChiTrait.get_conditional_stat_bonus_with_state(&state, 0, &pet, "attack"), 0.0);
    }
}
