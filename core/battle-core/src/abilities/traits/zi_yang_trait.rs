use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 滋养 — 圣草迪莫：首领化成功时首个技能替换为草系愿力冲击（整场持续）；每次造成克制伤害叠加攻防速+20%（上限 99 层），回复2能量。
pub struct ZiYangTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZiYangTrait);

impl Trait for ZiYangTrait {
    crate::balance::bind_handler!();
    fn on_leader_transform(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        super::cai_jue_trait::apply_willpower_replacement(ctx, side_idx, "grass", "滋养");
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if type_modifier <= 1.0 { return; }
        let current = ctx.get_trait_buff_stacks(attacker_idx, "滋养");
        if current > 0 {
            let limit = super::zui_hao_de_huo_ban_trait::ZuiHaoDeHuoBanTrait::MAX_STACKS;
            ctx.add_trait_buff(attacker_idx, "滋养", (current + ctx.battle_rules().param_i32(741, 1)).min(limit));
            ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(457, 2));
            return;
        }
        ctx.add_trait_buff(attacker_idx, "滋养", 1);
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(457, 2));
    }

    fn get_conditional_stat_bonus_with_state(&self, state: &BattleState, side_idx: usize, _pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" && stat != "defense" && stat != "speed" { return 0.0; }
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("滋养").copied().unwrap_or(0);
        if stacks <= 0 { return 0.0; }
        stacks as f64 * self.bound_rules().param_f64(124, 0.20)
    }

    fn get_passive_bonus_label(&self, state: &BattleState, side_idx: usize, _pet: &PetBattleState) -> Option<String> {
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("滋养").copied().unwrap_or(0);
        if stacks <= 0 { return None; }
        Some(format!("攻防速+{}%", stacks * 20))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::trait_registry::TraitRegistry;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn dimo_family_stacks_on_consecutive_super_effective_hits() {
        let registry = TraitRegistry::default_registry();
        for name in ["最好的伙伴", "裁决", "滋养", "点燃", "净化"] {
            let implementation = registry.resolve(name).unwrap();
            let mut state = create_test_battle_state();
            state.sides[0].current_pet_mut().energy = 0;
            let skill = state.sides[0].current_pet().spec.skills[0].clone();
            for (effectiveness, expected_stacks) in [(1.0, 0), (2.0, 1), (2.0, 2)] {
                let mut context = EngineContext::new(&mut state, 0, 1);
                implementation.on_after_skill_damage(&mut context, 0, 1, &skill, effectiveness, 2, false, 40);
                let pet = state.sides[0].current_pet();
                // ADR-571 D32：最好的伙伴改为克制伤害后**立即**入层（129706 T6 铁证：
                // 棘突克制命中后同回合对方灵媒按 3 层防御 ×1.6 结算 225）；不再等回合末。
                assert_eq!(pet.trait_buffs.get(name).copied().unwrap_or(0), expected_stacks, "{name}");
                assert_eq!(pet.energy, expected_stacks * 2, "{name}");
                for stat in ["attack", "defense", "speed"] {
                    assert_eq!(
                        implementation.get_conditional_stat_bonus_with_state(&state, 0, pet, stat),
                        f64::from(expected_stacks) * 0.20,
                        "{name}: {stat}"
                    );
                }
            }
            for start in [98, 99] {
                let pet = state.sides[0].current_pet_mut();
                pet.trait_buffs.insert(name.into(), start);
                pet.energy = 0;
                let mut context = EngineContext::new(&mut state, 0, 1);
                implementation.on_after_skill_damage(&mut context, 0, 1, &skill, 2.0, 2, false, 40);
                let pet = state.sides[0].current_pet();
                assert_eq!(pet.trait_buffs[name], 99, "{name}");
                assert_eq!(pet.energy, 2, "{name}");
            }
        }
    }
}
