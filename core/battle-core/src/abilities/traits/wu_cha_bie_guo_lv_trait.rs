use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 无差别过滤 — 在场时己方连击技连击数固定为2（2026-12-26 语料校正）。
///
/// 实际实现效果：仅对连击技（`skill.is_combo`）返回 Some(2)；非连击技返回 None，
/// 保留原有 1 段。依据：Dart 参考端 `287_wu_cha_bie_guo_lv_trait.dart` 同一
/// `if (!skill.isCombo) return null` 判定 + 60 局语料实证（389142 T6 地刺 /
/// 129706 T1 应对！羽刃：持有者「无差别过滤」在场时观测仍是 1 段，旧实现把
/// 非连击技也翻成 2 段导致对比伤害恰为 2 倍）。
pub struct WuChaBieGuoLvTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub WuChaBieGuoLvTrait);

impl Trait for WuChaBieGuoLvTrait {
    crate::balance::bind_handler!();
    fn get_hit_count_override(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<i32> {
        if !skill.is_combo {
            return None;
        }
        Some(self.bound_rules().param_i32(358, 2))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_overrides_combo_skills() {
        let state = BattleState::default();
        let combo = BattleSkillSpec { is_combo: true, ..Default::default() };
        let single = BattleSkillSpec { is_combo: false, ..Default::default() };
        assert_eq!(WuChaBieGuoLvTrait.get_hit_count_override(&state, 0, &combo), Some(2));
        assert_eq!(WuChaBieGuoLvTrait.get_hit_count_override(&state, 0, &single), None);
    }
}
