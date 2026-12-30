use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

/// 毒腺 ?使用??1 的技能后，敌方获?4 层中?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际中毒施加逻辑?
pub struct DuXianTrait;

impl DuXianTrait {
    /// 施加的中毒层?
    pub const POISON_STACKS: i32 = 4;
}

impl Trait for DuXianTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅能耗 <= 1 的技能触发
        if skill.energy_cost > ctx.battle_rules().param_i32(598, 1) {
            return;
        }

        // 防守方阵亡则不施加（给已阵亡精灵施加中毒无意义）
        if ctx.get_current_hp(defender_idx) <= 0 {
            return;
        }

        ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(506, Self::POISON_STACKS));
    }
}
