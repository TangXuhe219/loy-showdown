//! 身份锚点（勿以拼音文件名猜特性名）：官方名「“国王”的威严」，种子库 trait_uid=f8378de6b497aa67。
use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// "国王"的威严 — "挺起胸脯"的别名（原始能耗1的技能威力+50%）。
///
/// 复用 TingQiXiongPuTrait 的逻辑，注册时使用同一实例。
pub struct GuoWangDeWeiYanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GuoWangDeWeiYanTrait);

impl GuoWangDeWeiYanTrait {
    /// 威力提升比例：+50%。
    pub const POWER_BONUS: f64 = 0.50;
}

impl Trait for GuoWangDeWeiYanTrait {
    crate::balance::bind_handler!();
    fn get_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        if skill.energy_cost != self.bound_rules().param_i32(620, 1) { return 0.0; }
        self.bound_rules().param_f64(152, Self::POWER_BONUS)
    }
}
