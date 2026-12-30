use super::super::r#trait::Trait;

/// 缩壳 — 携带的防御技能能耗 -2（被动型）。
///
/// 效果由 [PetBattleState.totalCostReduction] 通过 spec.traitName 直接查询，
/// 本类不实现任何触发逻辑。详见 Flutter 端文档注释。
///
/// 实际实现效果：
/// - 类型：被动型能耗减免（不依赖 traitBuffs 累积，不依赖 onSwitchIn 触发）
/// - 触发条件：持有者使用的技能为防御技能（[BattleSkillSpec.isDefense] == true）
/// - 效果：有效能耗 -2（固定值，不叠加）
/// - 实现位置：[PetBattleState.totalCostReduction] 通过 spec.traitName 直接查询
pub struct ShellTuckTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShellTuckTrait);

impl ShellTuckTrait {
    /// 防御技能能耗减免量（固定 -2）。
    pub const COST_REDUCTION: i32 = 2;
}

impl Trait for ShellTuckTrait {
    crate::balance::bind_handler!();
    /// 官方文本「携带的防御技能能耗-2」：被动型，仅防御技能生效（固定值）。
    /// 消费点：技能阶段 `get_self_cost_increase`（返回负值 = 减免）。
    fn get_self_cost_increase(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
        skill: &crate::models::battle_skill_spec::BattleSkillSpec,
    ) -> i32 {
        if skill.is_defense() {
            -self.bound_rules().param_i32(804, Self::COST_REDUCTION)
        } else {
            0
        }
    }
}
