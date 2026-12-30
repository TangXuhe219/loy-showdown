use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 鼓气 — 使用实际能耗为 3 的技能后，双攻与双防 +20%（累积型，上限 50 层）。
///
/// 换人清空（非永久，与「最好的伙伴」一致；官方案文无「永久」字样，
/// 永久版是「三鼓作气」）。属性落点：[Trait::get_conditional_stat_bonus]
/// 的 `attack`（双攻）+ `defense`（双防）通道。
pub struct GuQiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GuQiTrait);

impl GuQiTrait {
    /// 每层攻防加成倍率。
    pub const BONUS_PER_STACK: f64 = 0.20;
    /// 层数上限。
    pub const MAX_STACKS: i32 = 50;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "鼓气";
}

impl Trait for GuQiTrait {
    crate::balance::bind_handler!();
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅实际能耗 == 3 时触发
        if effective_cost != ctx.battle_rules().param_i32(105, 3) {
            return;
        }

        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        if current >= ctx.battle_rules().param_i32(525, Self::MAX_STACKS) {
            return;
        }

        ctx.add_trait_buff(attacker_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(619, 1));
    }

    /// 攻防通道（`attack` 双攻 / `defense` 双防）：每层 +20%。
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
        stacks as f64 * self.bound_rules().param_f64(149, Self::BONUS_PER_STACK)
    }
}
