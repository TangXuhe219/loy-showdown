use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 爆燃：使用火系技能后获得双攻永久+30%（累积型，上限50层）。
///
/// 数值真源 = 官方描述文本「使用火系技能后，获得双攻永久+30%」（种子库
/// `traits.description`，L1-018 / CORR-BATTLE-003）：**不是** +40%（旧文件注释笔误）。
/// 层数账本：技能阶段末累积 `trait_buffs['爆燃']`；
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack` 通道（双攻）。
/// 与「助燃」同型，区别：倍率 30% vs 20%、且为本场永久（换人不消失）。
pub struct BaoRanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BaoRanTrait);

impl BaoRanTrait {
    /// 层数上限。
    pub const MAX_STACKS: i32 = 50;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "爆燃";
    /// 每层双攻加成倍率（0.30 = +30%）。
    pub const BONUS_PER_STACK: f64 = 0.30;
}

impl Trait for BaoRanTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool { true }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if skill.r#type != "fire" { return; }
        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        if current >= ctx.battle_rules().param_i32(468, Self::MAX_STACKS) { return; }
        ctx.add_trait_buff(attacker_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(566, 1));
    }

    /// 双攻加成通道（`attack`）：每层 +30%（永久累积）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0).max(0);
        stacks as f64 * self.bound_rules().param_f64(126, Self::BONUS_PER_STACK)
    }
}
