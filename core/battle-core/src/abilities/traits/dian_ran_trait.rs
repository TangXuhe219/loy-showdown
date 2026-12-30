use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 点燃 — 圣火迪莫：首领化成功时首个技能替换为火系愿力冲击（整场持续）；每次造成克制伤害叠加攻防速+20%（上限 99 层），回复2能量。
pub struct DianRanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DianRanTrait);

impl Trait for DianRanTrait {
    crate::balance::bind_handler!();
    fn on_leader_transform(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        super::cai_jue_trait::apply_willpower_replacement(ctx, side_idx, "fire", "点燃");
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if type_modifier <= 1.0 { return; }
        let current = ctx.get_trait_buff_stacks(attacker_idx, "点燃");
        if current > 0 {
            let limit = super::zui_hao_de_huo_ban_trait::ZuiHaoDeHuoBanTrait::MAX_STACKS;
            ctx.add_trait_buff(attacker_idx, "点燃", (current + ctx.battle_rules().param_i32(588, 1)).min(limit));
            ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(63, 2));
            return;
        }
        ctx.add_trait_buff(attacker_idx, "点燃", 1);
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(63, 2));
    }

    fn get_conditional_stat_bonus_with_state(&self, state: &BattleState, side_idx: usize, _pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" && stat != "defense" && stat != "speed" { return 0.0; }
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("点燃").copied().unwrap_or(0);
        if stacks <= 0 { return 0.0; }
        stacks as f64 * self.bound_rules().param_f64(31, 0.20)
    }

    fn get_passive_bonus_label(&self, state: &BattleState, side_idx: usize, _pet: &PetBattleState) -> Option<String> {
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("点燃").copied().unwrap_or(0);
        if stacks <= 0 { return None; }
        Some(format!("攻防速+{}%", stacks * 20))
    }
}
