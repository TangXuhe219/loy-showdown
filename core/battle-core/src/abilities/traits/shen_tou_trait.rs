use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 渗透 — 己方精灵每使用 1 次武系或地系技能，自己入场时攻防 +5%/层。
///
/// 场下累积计数器（永久，换人保留，无上限）。属性落点：
/// [Trait::get_conditional_stat_bonus] 的 `attack`（双攻）+ `defense`（双防）通道。
pub struct ShenTouTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShenTouTrait);

impl ShenTouTrait {
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "渗透";
    /// 每层攻防加成倍率（0.05 = +5%）。
    pub const BONUS_PER_STACK: f64 = 0.05;
}

impl Trait for ShenTouTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool { true }

    fn on_ally_after_skill_damage(&self, ctx: &mut dyn EffectContext, _side_idx: usize, my_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _type_modifier: f64) {
        if skill.r#type != "fighting" && skill.r#type != "ground" { return; }
        let current = ctx.get_trait_buff_stacks_by_pet_idx(_side_idx, my_idx, Self::BUFF_KEY);
        ctx.set_trait_buff_by_pet_idx(_side_idx, my_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(676, 1));
    }

    /// 攻防通道（`attack` 双攻 / `defense` 双防）：每层 +5%（永久累积）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if !matches!(stat, "attack" | "defense") {
            return 0.0;
        }
        let stacks = pet
            .trait_buffs
            .get(Self::BUFF_KEY)
            .copied()
            .unwrap_or(0)
            .max(0);
        stacks as f64 * self.bound_rules().param_f64(208, Self::BONUS_PER_STACK)
    }
}
