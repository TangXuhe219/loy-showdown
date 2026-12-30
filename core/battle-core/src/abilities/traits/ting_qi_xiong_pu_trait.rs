use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 挺起胸脯 — 原始能耗为 1 的技能威力 +50%。
///
/// 每次使用技能时被动判定，无层数、无状态存储。
/// 与"浸润"特性 / 湿润印记的能耗减免完全解耦：
/// 即使实际能耗被减到 0，只要技能原始能耗为 1 就触发；
/// 反之原始能耗为 2 的技能即使被减到 1 也不触发。
///
/// 注意：与 `"国王"的威严` 特性效果完全相同，注册时共用本类实例。
pub struct TingQiXiongPuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TingQiXiongPuTrait);

impl TingQiXiongPuTrait {
    /// 威力提升比例：+50%。
        const POWER_BONUS: f64 = 0.5;
}

impl Trait for TingQiXiongPuTrait {
    crate::balance::bind_handler!();
    fn get_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        // 仅当技能"原始"能耗为 1 时生效。
        // 判的是 skill.energyCost（原始能耗），而非引擎计算的 effectiveCost，
        // 因此不受浸润特性/湿润印记的减免影响。
        if skill.energy_cost != self.bound_rules().param_i32(703, 1) {
            return 0.0;
        }
        self.bound_rules().param_f64(221, Self::POWER_BONUS)
    }
}
