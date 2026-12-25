//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 3 个技能效果官方名：
//! - 官方名「毒针」，种子库 skill_uid=9ad0359343763497。
//! - 官方名「毒液渗透」，种子库 skill_uid=8fa61dae4ba8d9f8。
//! - 官方名「腐蚀酸液」，种子库 skill_uid=595720f131c7ceba。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;
/// 中毒状态附加 — 攻击后给敌方附加 N 层中毒。
pub struct PoisonStatusEffect(pub i32);
impl SkillEffect for PoisonStatusEffect {
    fn get_conditional_cost_delta(&self, state: &crate::models::battle_state::BattleState,
        side: usize, skill: &BattleSkillSpec) -> i32 {
        if skill.name != "毒液渗透" { return 0; }
        -state.sides[1 - side].current_pet().status_stacks(StatusType::Poison)
    }

    fn apply_after_damage(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &DamageResult) {
        ctx.add_status(defender_idx, StatusType::Poison, self.0);
    }
}