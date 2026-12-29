use crate::abilities::r#trait::{EntryType, Trait};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;
use crate::engine::effect_context::EffectContext;

/// 全神贯注 — 入场/首领化获得物攻+100%（5 层），每次行动后 -20%（-1 层）。
///
/// 层数账本：`trait_buffs['全神贯注']`（5 → 4 → 3 → 2 → 1 → 0，0 时删条目）。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `physicalAttack` 通道。
/// 与「专注力」的区别：专注力行动一次即整条清零，本特性逐层递减。
pub struct QuanShenGuanZhuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub QuanShenGuanZhuTrait);

impl QuanShenGuanZhuTrait {
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "全神贯注";
    /// 每层物攻加成倍率（0.20 = +20%）；5 层 = +100%。
    pub const BONUS_PER_STACK: f64 = 0.20;
    /// 入场/首领化写入层数。
    pub const INITIAL_STACKS: i32 = 5;
}

impl Trait for QuanShenGuanZhuTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, ctx.battle_rules().param_i32(752, Self::INITIAL_STACKS));
    }

    fn on_leader_transform(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, ctx.battle_rules().param_i32(752, Self::INITIAL_STACKS));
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
        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        if current <= 0 { return; }
        if current <= ctx.battle_rules().param_i32(517, 1) {
            ctx.remove_trait_buff(attacker_idx, Self::BUFF_KEY);
        } else {
            ctx.add_trait_buff(attacker_idx, Self::BUFF_KEY, current - ctx.battle_rules().param_i32(517, 1));
        }
    }

    /// 物攻加成通道（`physicalAttack`）：每层 +20%（逐层衰减后实时生效）。
    ///
    /// 仅物攻通道——魔攻/防御/速度不受影响。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "physicalAttack" {
            return 0.0;
        }
        let stacks = pet
            .trait_buffs
            .get(Self::BUFF_KEY)
            .copied()
            .unwrap_or(0)
            .max(0);
        stacks as f64 * self.bound_rules().param_f64(200, Self::BONUS_PER_STACK)
    }
}
