use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 蒸汽膨胀：队友使用火系技能后场下计数+1，入场时全技能威力+10/层。
///
/// 实际实现效果：
/// - is_permanent = true，计数器跨换人保留
/// - on_ally_after_skill_damage：队友使用火系技能时，场下计数器 +1（上限 99）
/// - get_fixed_power_modifier：入场后每层计数器提供全技能威力 +10
pub struct ZhengQiPengZhangTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhengQiPengZhangTrait);

impl ZhengQiPengZhangTrait {
    /// 计数器存储 key。
    pub const BUFF_KEY: &'static str = "蒸汽膨胀";
    /// 累计层数上限。
    pub const MAX_STACKS: i32 = 99;
    /// 每层固定威力加成值。
    pub const POWER_PER_STACK: i32 = 10;
}

impl Trait for ZhengQiPengZhangTrait {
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
        // 仅当队友使用火系技能时触发
        if skill.r#type != "fire" { return; }

        // my_idx 为持有此特性的场下精灵在 side.pets 中的索引
        let current = ctx.get_trait_buff_stacks_by_pet_idx(ally_idx, my_idx, Self::BUFF_KEY);
        if current >= ctx.battle_rules().param_i32(837, Self::MAX_STACKS) { return; }

        ctx.set_trait_buff_by_pet_idx(ally_idx, my_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(738, 1));
    }

    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = state.sides[side_idx].current_pet();
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0);
        if stacks <= 0 { return 0; }
        stacks * self.bound_rules().param_i32(838, Self::POWER_PER_STACK)
    }
}
