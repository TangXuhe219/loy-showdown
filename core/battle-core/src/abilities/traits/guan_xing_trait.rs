use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::team_mark::MarkType;

/// 观星 — 敌方每有1层星陨印记，自己的地系技能威力+20%。
///
/// 走 powerPercentDelta 通道（"技能威力增减%"），
/// 与印记/能力等级等其他威力增减来源在同一括号内累加。
///
/// 纯查询型特性：不写状态、不依赖 traitBuffs，每次实时查询敌方 negMark。
pub struct GuanXingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GuanXingTrait);

impl GuanXingTrait {
    /// 每层星陨印记的威力加成比例：+20%（官方文本口径，CORR-BATTLE-003；
    /// 此前 0.15 无台账/裁定支持，审计发现与种子库描述不符）。
        const POWER_BONUS_PER_STACK: f64 = 0.20;
}

impl Trait for GuanXingTrait {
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

        // 获取对方队伍的星陨印记层数
        let opponent_side = &state.sides[1 - side_idx];
        let stacks = opponent_side
            .neg_mark
            .as_ref()
            .filter(|m| m.r#type == MarkType::Meteor)
            .map(|m| m.stacks)
            .unwrap_or(0);

        if stacks <= 0 {
            return 0.0;
        }

        stacks as f64 * self.bound_rules().param_f64(150, Self::POWER_BONUS_PER_STACK)
    }
}
