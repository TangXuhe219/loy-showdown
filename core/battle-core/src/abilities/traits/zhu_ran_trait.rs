use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 助燃：使用火系技能后获得双攻+20%（累积型，上限50层，换人清空）。
///
/// 层数账本：技能阶段末 `on_after_skill_damage` 累积 `trait_buffs['助燃']`；
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack` 通道（双攻）。
pub struct ZhuRanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhuRanTrait);

impl ZhuRanTrait {
    /// 层数上限。
    pub const MAX_STACKS: i32 = 50;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "助燃";
    /// 每层双攻加成倍率（0.20 = +20%）。
    pub const BONUS_PER_STACK: f64 = 0.20;
}

impl Trait for ZhuRanTrait {
    crate::balance::bind_handler!();
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if skill.r#type != "fire" { return; }
        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        if current >= ctx.battle_rules().param_i32(839, Self::MAX_STACKS) { return; }
        ctx.add_trait_buff(attacker_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(740, 1));
    }

    /// 双攻加成通道（`attack`）：每层 +20%。
    ///
    /// `attack` 通道同时作用于物攻与魔攻（不影响防御/速度）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0).max(0);
        stacks as f64 * self.bound_rules().param_f64(236, Self::BONUS_PER_STACK)
    }
}
