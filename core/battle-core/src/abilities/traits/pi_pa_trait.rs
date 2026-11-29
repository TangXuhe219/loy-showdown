//! 身份锚点（勿以拼音文件名猜特性名）：官方名「噼啪噼啪！」，种子库 trait_uid=3109fda48d3115fb。
use crate::abilities::r#trait::{EntryType, Trait};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::engine::effect_context::EffectContext;

/// 噼啪！：入场后首次行动，所选技能使用次数+1（扣2次能耗造成2次伤害）。
///
/// 实际实现效果：
/// - on_switch_in：入场时写入 overdrive buff（过载待命），引擎在首次技能结算后消耗
/// - 过载机制：引擎在技能结算后检查 overdrive buff，按层数额外释放技能
/// - 换人重新入场后刷新，可再次触发过载
pub struct PiPaTrait;

impl Trait for PiPaTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // 入场时写入过载标记（1层 = 1次额外释放）
        // 引擎在技能结算后检查并消耗 overdrive buff
        ctx.add_trait_buff(side_idx, "噼啪！", 1);
    }

    fn on_after_skill_damage(&self, _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 过载消耗由引擎在技能结算后处理，特性无需额外操作
    }
}