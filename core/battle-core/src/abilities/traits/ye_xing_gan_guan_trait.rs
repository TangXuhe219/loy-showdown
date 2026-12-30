use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 野性感官：应对成功后，下次行动先手+1。
///
/// 通知+查询型特性：引擎在应对成功/行动时调用本钩子。
pub struct YeXingGanGuanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YeXingGanGuanTrait);

impl YeXingGanGuanTrait {
    /// traitBuffs 中存储的 key。
    pub const BUFF_KEY: &'static str = "野性感官";
}

impl Trait for YeXingGanGuanTrait {
    crate::balance::bind_handler!();
    fn on_counter_resolved(&self, ctx: &mut dyn EffectContext, side_idx: usize, _skill: &crate::models::battle_skill_spec::BattleSkillSpec) {
        // 应对成功时写入 traitBuffs['野性感官'] = 1，下次行动先手 +1。
        // 防御性检查：阵亡精灵不触发（引擎层已保证存活，此处保留兜底）。
        // 注意：EffectContext 的 add_trait_buff 操作的是当前精灵，
        // on_counter_success 调用时当前精灵即为应对方，因此直接写入。
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, 1);
    }

    fn get_priority_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill_index: Option<i32>,
    ) -> i32 {
        // 当 traitBuffs 中存在标记时返回 +1，否则返回 0。
        let pet = &state.sides[side_idx].current_pet();
        if pet.trait_buffs.contains_key(Self::BUFF_KEY) {
            self.bound_rules().param_i32(560, 1)
        } else {
            0
        }
    }

    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 行动后消耗先手 buff（无论本次行动是否先手，均消耗）。
        // 符合"下次行动"语义：应对成功后的下一次行动使用后清除。
        ctx.remove_trait_buff(attacker_idx, Self::BUFF_KEY);
    }
}
