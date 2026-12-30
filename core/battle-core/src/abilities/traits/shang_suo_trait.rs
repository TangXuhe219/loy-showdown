use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::engine::effect_context::EffectContext;

/// 上锁监听实际释放，攻击不依赖是否造成伤害，防御在自身减冷却之后结算。
pub struct ShangSuoTrait;

impl Trait for ShangSuoTrait {
    fn on_opponent_released(&self, ctx: &mut dyn EffectContext, actor: usize, skill: &BattleSkillSpec) {
        ctx.add_skill_cooldown(actor, &skill.name, ctx.battle_rules().param_i32(674, 1));
        ctx.add_log(format!("    [上锁] 【{}】冷却+{v0}回合", skill.name,
                v0 = ctx.battle_rules().param_i32(674, 1)));
    }
}
