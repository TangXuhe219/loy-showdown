use crate::abilities::r#trait::{EntryType, Trait};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;
use crate::engine::effect_context::EffectContext;

/// 专注力 — 入场首回合获得物攻+100%，行动一次后整条清零。
///
/// 层数账本：入场写 `trait_buffs['专注力'] = 5`，释放任何技能后整条删除
/// （引擎在技能阶段末经 [Trait::on_after_skill_damage] 调用）。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `physicalAttack` 通道
/// （仅物攻，不影响魔攻/防御/速度）。
pub struct ZhuanZhuLiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhuanZhuLiTrait);

impl ZhuanZhuLiTrait {
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "专注力";
    /// 每层物攻加成倍率（0.20 = +20%）；5 层 = +100%。
    pub const BONUS_PER_STACK: f64 = 0.20;
    /// 入场写入层数。
    pub const INITIAL_STACKS: i32 = 5;
}

impl Trait for ZhuanZhuLiTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, ctx.battle_rules().param_i32(841, Self::INITIAL_STACKS));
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
        ctx.remove_trait_buff(attacker_idx, Self::BUFF_KEY);
    }

    /// 物攻加成通道（`physicalAttack`）：每层 +20%，5 层 = +100%。
    ///
    /// 仅物攻通道——魔攻/防御/速度不受影响（对齐官方文案「获得物攻+100%」）。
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
        stacks as f64 * self.bound_rules().param_f64(237, Self::BONUS_PER_STACK)
    }
}
