use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::Weather;
use crate::models::team_mark::MarkType;

/// 电子音乐 ?雷鸣天气下使用电系技能后，敌方获?层引?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际印记施加逻辑?
pub struct DianZiYinYueTrait;

impl Trait for DianZiYinYueTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 触发条件 1：当前天气为雷鸣
        if ctx.get_weather() != Weather::Thunder {
            return;
        }
        // 触发条件 2：本次技能为电系
        if skill.r#type != "electric" {
            return;
        }

        let defender_side_idx = ctx.opponent_index(attacker_idx);
        // 施加 1 层引电印记
        ctx.add_mark(defender_side_idx, MarkType::ElectricInduction, ctx.battle_rules().param_i32(64, 1));
    }
}
