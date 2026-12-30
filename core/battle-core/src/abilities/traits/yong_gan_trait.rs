use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 勇敢 — 携带的原始能耗 > 3 的技能威力 +40%。
///
/// 每次使用技能时被动判定，无层数、无状态存储。
/// 与能耗减免类特性完全解耦：判的是 skill.energyCost（原始基础能耗），
/// 而非运行时有效能耗。
pub struct YongGanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YongGanTrait);

impl YongGanTrait {
    /// 威力提升比例：+40%。
        const POWER_BONUS: f64 = 0.4;
}

impl Trait for YongGanTrait {
    crate::balance::bind_handler!();
    fn get_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        // 仅当技能"原始"能耗 > 3 时生效。
        // 判的是 skill.energyCost（原始基础能耗），而非 effectiveCost，
        // 因此不受浸润/湿润印记等能耗减免影响。
        if skill.energy_cost <= self.bound_rules().param_i32(419, 3) {
            return 0.0;
        }
        self.bound_rules().param_f64(231, Self::POWER_BONUS)
    }
}
