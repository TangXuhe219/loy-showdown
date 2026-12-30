//! 身份锚点（勿以拼音文件名猜技能名）：官方名「暗突袭」，种子库 skill_uid=5f46a2f6b4327d8c。
use crate::abilities::skill_effect::SkillEffect;
/// 暗突袭 — 50% 吸血 + 应对成功时威力翻倍。
pub struct AnTuXiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub AnTuXiSkillEffect);
impl SkillEffect for AnTuXiSkillEffect {
    crate::balance::bind_handler!();
    fn get_counter_success_power_percent_delta(&self, _: &crate::models::battle_state::BattleState,
        _: usize, _: &crate::models::battle_skill_spec::BattleSkillSpec) -> f64 { self.bound_rules().param_f64(168, 1.0) }

    fn lifesteal_rate(&self) -> f64 { self.bound_rules().param_f64(0, 0.5) }
}
