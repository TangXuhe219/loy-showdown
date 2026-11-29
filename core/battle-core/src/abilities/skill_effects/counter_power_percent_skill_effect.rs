//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
use crate::abilities::skill_effect::SkillEffect;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 应对威力倍率 — 应对成功时威力增加百分比。
pub struct CounterPowerPercentSkillEffect(pub f64);
impl SkillEffect for CounterPowerPercentSkillEffect {
    fn get_counter_success_power_percent_delta(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> f64 { self.0 }
}