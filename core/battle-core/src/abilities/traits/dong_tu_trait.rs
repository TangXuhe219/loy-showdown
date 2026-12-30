use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 冻土 — 每携带1个冰系技能进入战斗，地系技能威力+10%。
///
/// 走 powerPercentDelta 通道（"技能威力增减%"），
/// 与印记/能力等级等其他威力增减来源在同一括号内累加。
///
/// 纯查询型特性：不写状态、不依赖 traitBuffs，每次实时查询技能列表。
pub struct DongTuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DongTuTrait);

impl DongTuTrait {
    /// 每个冰系技能的威力加成比例：+10%。
        const POWER_BONUS_PER_ICE_SKILL: f64 = 0.10;
}

impl Trait for DongTuTrait {
    crate::balance::bind_handler!();
    fn get_power_percent_delta(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        // (trait condition)
        if skill.r#type != "ground" {
            return 0.0;
        }

        // 统计自身携带的冰系技能数量
        let pet = state.sides[side_idx].current_pet();
        let ice_skill_count = pet
            .spec
            .skills
            .iter()
            .filter(|s| s.r#type == "ice")
            .count();

        if ice_skill_count == 0 {
            return 0.0;
        }

        ice_skill_count as f64 * self.bound_rules().param_f64(142, Self::POWER_BONUS_PER_ICE_SKILL)
    }
}
