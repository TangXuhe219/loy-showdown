//! 身份锚点（勿以拼音文件名猜特性名）：官方名「石天平」，种子库 trait_uid=40a70d11f104dcf6。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 石天??技能能耗高于敌方能量时，技能阶段结束时敌方失去差值能?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际能量扣除逻辑?
pub struct ShiTianPingTrait;

impl Trait for ShiTianPingTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 防守方阵亡时不触发（引擎已保证攻击方存活）
        if _defender_defeated { return; }

        let skill_cost = skill.energy_cost;
        let defender_energy = ctx.get_energy(defender_idx);

        // 仅当技能能耗 > 敌方能量时触发
        if skill_cost <= defender_energy { return; }

        let diff = skill_cost - defender_energy;
        ctx.lose_energy(defender_idx, diff);
    }
}