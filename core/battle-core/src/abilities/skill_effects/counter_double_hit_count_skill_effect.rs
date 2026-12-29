//! 身份锚点（勿以拼音文件名猜技能名）：官方名「连续爪击」，种子库 skill_uid=a68590713bb0c853。
use crate::abilities::skill_effect::SkillEffect;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 应对连击翻倍 — 应对成功时连击次数翻倍。
pub struct CounterDoubleHitCountSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub CounterDoubleHitCountSkillEffect);
impl SkillEffect for CounterDoubleHitCountSkillEffect {
    crate::balance::bind_handler!();
    fn get_counter_success_hit_count(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec, original_hit_count: i32) -> i32 { original_hit_count * self.bound_rules().param_i32(584, 2) }
}
