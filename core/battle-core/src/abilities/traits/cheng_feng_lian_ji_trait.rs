use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 乘风连击：使用翼系技能后获得连击+1（累积型，离场清除）。
///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// 在 [AbilityHooks] 中执行实际 traitBuffs 累积逻辑。
///
/// 连击加成仅对连击技能（[BattleSkillSpec.isCombo]）生效。
pub struct ChengFengLianJiTrait;

impl ChengFengLianJiTrait {
    /// traitBuffs 中存储本特性累积连击层数的 key。
    pub const BUFF_KEY: &'static str = "乘风连击";

    /// 每次使用翼系技能增加的连击数。
        const COMBO_PER_ACTION: i32 = 1;
}

impl Trait for ChengFengLianJiTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅翼系（flying）技能触发
        if skill.r#type != "flying" {
            return;
        }
        let current = ctx.get_trait_buff_stacks(_attacker_idx, Self::BUFF_KEY);
        ctx.add_trait_buff(_attacker_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(480, Self::COMBO_PER_ACTION));
    }

    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 连击加成仅对连击技能生效。
        if !skill.is_combo {
            return skill.max_hits.unwrap_or(1).max(1);
        }

        let pet = state.sides[side_idx].current_pet();
        let bonus = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0);

        skill.max_hits.unwrap_or(1).max(1) + bonus
    }
}
