//! 身份锚点（勿以拼音文件名猜特性名）：官方名「氧循环」，种子库 trait_uid=6af81348efb51383。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 氧循??使用草系技能后回复10%生命?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际回复逻辑?///
/// 实际实现效果?/// - 触发时机：技能阶段结束时（检查阵亡后），仅攻击方存活时触?/// - 触发条件：攻击方使用的技能属性为草系（skill.type == 'grass'?/// - 效果：回?maxHp × 10%（四舍五入），不超过 maxHp 上限
/// - 无层数叠加，每次独立回复
pub struct OxygenCycleTrait;

impl OxygenCycleTrait {
    /// 回复比例?0% 最大生命?
    pub const HEAL_RATIO: f64 = 0.10;
}

impl Trait for OxygenCycleTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if skill.r#type != "grass" { return; }
        let heal = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(163, Self::HEAL_RATIO)) as i32;
        if heal > 0 && ctx.get_current_hp(attacker_idx) < ctx.get_max_hp(attacker_idx) {
            ctx.heal(attacker_idx, heal);
        }
}
}
