use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 不移 — 携带的无额外效果的攻击技能，威力+30%。
///
/// 纯查询型特性，不覆写任何生命周期钩子。
/// 仅覆写 [getPowerModifier]，满足条件时返回 0.3，不满足返回 0.0。
pub struct BuYiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BuYiTrait);

impl BuYiTrait {
    /// 无额外效果攻击技能威力+30%。
        const POWER_BONUS: f64 = 0.3;
}

impl Trait for BuYiTrait {
    crate::balance::bind_handler!();
    fn get_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        // (trait condition)
        if !skill.is_attack() {
            return 0.0;
        }
        // 有额外效果的技能（如附加中毒、减益等）不享受加成
        if skill.has_additional_effects {
            return 0.0;
        }
        self.bound_rules().param_f64(130, Self::POWER_BONUS)
    }
}
