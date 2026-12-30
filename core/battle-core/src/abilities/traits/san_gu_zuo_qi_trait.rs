use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 三鼓作气 — 鼓气的永久版，换人后不消失。
///
/// 使用实际能耗为 3 的技能后，双攻与双防永久 +20%（累积型，上限 50 层）。
/// 与「鼓气」同型，仅 is_permanent 不同（换人保留 vs 换人清空）。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack` + `defense` 通道。
pub struct SanGuZuoQiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SanGuZuoQiTrait);

impl SanGuZuoQiTrait {
    /// 每层攻防加成倍率（0.20 = +20%）。
    pub const BONUS_PER_STACK: f64 = 0.20;
    /// 触发阈值：实际能耗 == 此值时触发。
    pub const TARGET_COST: i32 = 3;
    /// 层数上限。
    pub const MAX_STACKS: i32 = 50;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "三鼓作气";
}

impl Trait for SanGuZuoQiTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅当本次技能的实际有效能耗 == 3 时触发
        if _effective_cost != ctx.battle_rules().param_i32(800, Self::TARGET_COST) { return; }

        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        if current >= ctx.battle_rules().param_i32(799, Self::MAX_STACKS) { return; }

        ctx.add_trait_buff(attacker_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(665, 1));
    }

    /// 攻防通道（`attack` 双攻 / `defense` 双防）：每层 +20%（永久累积）。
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
        stacks as f64 * self.bound_rules().param_f64(205, Self::BONUS_PER_STACK)
    }
}
