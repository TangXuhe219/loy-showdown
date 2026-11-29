use crate::abilities::r#trait::{EntryType, Trait};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::engine::effect_context::EffectContext;

/// 生物电：入场后首次电系技能能耗-2（迸发机制）。
///
/// 实际实现效果：
/// - on_switch_in：写入 traitBuffs['生物电'] = 1（迸发待命标记）
/// - on_after_skill_damage：首次行动后消耗迸发标记（无论技能类型）
/// - 能耗减免通过 _traitCostReduction 自动聚合 traitBuffs['生物电'] 的值
/// - 换人重新入场后刷新，可再次触发迸发
pub struct ShengWuDianTrait;

impl ShengWuDianTrait {
    /// 迸发标记 key。
    pub const BURST_KEY: &'static str = "生物电";
}

impl Trait for ShengWuDianTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // 入场时写入迸发待命标记
        ctx.add_trait_buff(side_idx, Self::BURST_KEY, 1);
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 首次行动后消耗迸发标记（无论技能类型）
        ctx.remove_trait_buff(attacker_idx, Self::BURST_KEY);
    }
}