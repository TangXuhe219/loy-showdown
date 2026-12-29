use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 草木苏醒时：每次回复能量时，双攻+20%（累积型），攻击后重置。
///
/// 官方描述「每回复1能量，物攻和魔攻**永久**+20%，攻击后重置」：
/// 唯一的重置条件是「攻击后」，故特性增益层数按**永久**处理（换人不清空，
/// 见 `PetBattleState::clear_trait_buffs` 的保留谓词）；参考端未声明 permanent，
/// 属实现与官方文本不一致，本批按官方文本裁定。
pub struct CaoMuSuXingShiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub CaoMuSuXingShiTrait);

impl Trait for CaoMuSuXingShiTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_energy_gained(&self, ctx: &mut dyn EffectContext, side_idx: usize, amount: i32) {
        if amount <= 0 { return; }
        let current = ctx.get_trait_buff_stacks(side_idx, "草木苏醒时");
        ctx.add_trait_buff(side_idx, "草木苏醒时", current + amount);
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if _skill.is_attack() { ctx.remove_trait_buff(attacker_idx, "草木苏醒时"); }
    }

    fn get_conditional_stat_bonus_with_state(&self, state: &BattleState, side_idx: usize, _pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" { return 0.0; }
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("草木苏醒时").copied().unwrap_or(0);
        if stacks <= 0 { return 0.0; }
        stacks as f64 * self.bound_rules().param_f64(13, 0.20)
    }
}
