use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

/// 溶解腐蚀 — 溶解扩散的强化版：每个毒系技能对应的中毒层数从 1 提升到 2
/// （语义与触发时机同溶解扩散，见该文件 2026-10-14 修复说明：入场只记录、
/// **水系技能命中**才施加，入场不挂毒）。
pub struct RongJieFuShiTrait;

impl RongJieFuShiTrait {
    /// 特性在 traitBuffs 中的 key。
    pub const BUFF_KEY: &'static str = "溶解腐蚀";
    /// 每个毒系技能对应的中毒层数（与溶解扩散的唯一区别）。
    pub const POISON_STACKS_PER_SKILL: i32 = 2;
}

impl RongJieFuShiTrait {
    fn stored_poison_layers(ctx: &dyn EffectContext, attacker_idx: usize) -> i32 {
        let skills = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        if skills <= 0 { return 0; }
        skills * ctx.battle_rules().param_i32(790, Self::POISON_STACKS_PER_SKILL)
    }
}

impl Trait for RongJieFuShiTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext, side_idx: usize, pet_idx: usize, _entry_type: EntryType) {
        // 官方文本口径（CORR-BATTLE-003）：入场只统计携带的毒系技能数，不施加中毒
        let poison_count = ctx.count_skills_of_type(side_idx, pet_idx, "poison");
        if poison_count > 0 {
            ctx.add_trait_buff(side_idx, Self::BUFF_KEY, poison_count);
        }
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if skill.r#type != "water" { return; }
        if defender_defeated { return; }
        let layers = Self::stored_poison_layers(ctx, attacker_idx);
        if layers <= 0 { return; }
        ctx.add_status(defender_idx, StatusType::Poison, layers);
    }
}
