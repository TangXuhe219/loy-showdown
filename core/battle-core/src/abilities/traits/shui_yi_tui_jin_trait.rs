use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 水翼推进 — 队友使用水系技能后场下计数+1，入场时全技能能耗-1/层。
///
/// 计数器永久保留（is_permanent=true），上限 99 层。
pub struct ShuiYiTuiJinTrait;

impl ShuiYiTuiJinTrait {
    /// 计数器存储 key。
    pub const BUFF_KEY: &'static str = "水翼推进";
    /// 累计层数上限（用户确认：99，实际近似无上限）。
    pub const MAX_STACKS: i32 = 99;
}

impl Trait for ShuiYiTuiJinTrait {
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_ally_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        ally_idx: usize,
        my_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
    ) {
        if skill.r#type != "water" { return; }
        let current = ctx.get_trait_buff_stacks_by_pet_idx(ally_idx, my_idx, Self::BUFF_KEY);
        if current >= ctx.battle_rules().param_i32(810, Self::MAX_STACKS) { return; }
        ctx.set_trait_buff_by_pet_idx(ally_idx, my_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(683, 1));
    }
}
