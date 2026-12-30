use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 目空 — 携带的非光系技能，威力 +25%。
///
/// 走 powerPercentDelta 通道（"技能威力增减%"），
/// 与印记/能力等级等其他威力增减来源在同一括号内累加。
///
/// 纯查询型特性：不写状态、不依赖 traitBuffs，每次实时判定技能系别。
pub struct MuKongTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub MuKongTrait);

impl MuKongTrait {
    /// 非光系技能威力加成比例：+25%。
        const POWER_BONUS: f64 = 0.25;
}

impl Trait for MuKongTrait {
    crate::balance::bind_handler!();
    fn get_power_percent_delta(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        // (trait condition)
        if skill.r#type == "light" {
            return 0.0;
        }
        self.bound_rules().param_f64(162, Self::POWER_BONUS)
    }
}
