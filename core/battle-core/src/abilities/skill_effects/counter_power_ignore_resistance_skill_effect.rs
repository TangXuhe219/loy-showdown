//! 身份锚点（勿以拼音文件名猜技能名）：官方名「虫击」，种子库 skill_uid=59c8c771f45f3518。
use crate::abilities::skill_effect::SkillEffect;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 应对威力+无视抵抗 — 应对成功时威力增加且无视敌方系别抵抗。
pub struct CounterPowerIgnoreResistanceSkillEffect(pub f64);
impl SkillEffect for CounterPowerIgnoreResistanceSkillEffect {
    fn get_counter_success_power_percent_delta(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> f64 { self.0 }
    fn counter_success_ignores_resistance(&self) -> bool { true }
}