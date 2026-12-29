use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 水翼飞升 — 水翼推进的增强版，额外增加零能耗技能威力+30%。
///
/// 累积机制与能耗减免同 108 号"水翼推进"一致，
/// 额外通过 get_power_modifier 提供零能耗技能威力加成。
pub struct ShuiYiFeiShengTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShuiYiFeiShengTrait);

impl ShuiYiFeiShengTrait {
    /// 计数器存储 key。
    pub const BUFF_KEY: &'static str = "水翼飞升";
    /// 累计层数上限（用户确认：99，实际近似无上限）。
    pub const MAX_STACKS: i32 = 99;
    /// 零能耗技能威力加成比例（+30%）。
    pub const ZERO_COST_POWER_BONUS: f64 = 0.30;
}

impl Trait for ShuiYiFeiShengTrait {
    crate::balance::bind_handler!();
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
        if current >= ctx.battle_rules().param_i32(809, Self::MAX_STACKS) { return; }
        ctx.set_trait_buff_by_pet_idx(ally_idx, my_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(682, 1));
    }

    fn get_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        let pet = &state.sides[side_idx].current_pet();
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0);
        // 实际能耗 = 原始能耗 - 本特性累积减免层数（近似，引擎层还会聚合其他减免）
        let effective_cost = (skill.energy_cost - stacks).max(0);
        if effective_cost == 0 {
            self.bound_rules().param_f64(216, Self::ZERO_COST_POWER_BONUS)
        } else {
            0.0
        }
    }
}
