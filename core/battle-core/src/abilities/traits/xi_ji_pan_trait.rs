use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::team_mark::MarkType;

/// 吸积盘：回合结束时敌方获得 2 层星陨印记。
///
/// 实际实现效果：
/// - 触发时机：on_turn_end（回合末），无条件被动触发
/// - 效果：敌方队伍获得 2 层星陨印记（MarkType::Meteor），叠加无上限
/// - 印记为队伍级，换人不消失
/// - 阵亡约束：持有方阵亡时引擎不会调用本钩子（引擎层硬规则）
pub struct XiJiPanTrait;

impl XiJiPanTrait {
    /// 每回合施加的星陨印记层数。
    pub const STACKS_PER_TURN: i32 = 2;
}

impl Trait for XiJiPanTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let opponent_idx = ctx.opponent_index(side_idx);
        ctx.add_mark(opponent_idx, MarkType::Meteor, ctx.battle_rules().param_i32(823, Self::STACKS_PER_TURN));
    }
}
