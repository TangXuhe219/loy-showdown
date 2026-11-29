//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
/// 攻击后回复固定能量。
pub struct EnergyRecoverySkillEffect(pub i32);
impl SkillEffect for EnergyRecoverySkillEffect {
    fn apply_after_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &DamageResult) {
        ctx.gain_energy(attacker_idx, self.0);
    }
}