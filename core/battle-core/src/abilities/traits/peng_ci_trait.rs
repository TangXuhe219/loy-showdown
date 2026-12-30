use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 碰瓷 ?使用恶系技能后，敌方失?2 能量?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际能量扣除逻辑?///
/// 实际实现效果?/// - 触发时机：技能阶段结束时（检查阵亡后），仅攻击方存活时触?/// - 触发条件：攻击方使用的技能属性为恶系（skill.type == 'dark'?/// - 效果：防守方当前精灵能量 -2（loseEnergy 内部已限制不低于 0?/// - 阵亡约束：任意一方阵亡都不生?/// - 无层数叠加，每次独立触发
pub struct PengCiTrait;

impl PengCiTrait {
    /// 敌方失去的能量?
    pub const ENERGY_LOSS: i32 = 2;
}

impl Trait for PengCiTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if skill.r#type != "dark" { return; }
        ctx.lose_energy(defender_idx, ctx.battle_rules().param_i32(558, Self::ENERGY_LOSS));
}
}
