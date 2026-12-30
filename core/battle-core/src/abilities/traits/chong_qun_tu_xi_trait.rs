use crate::abilities::r#trait::Trait;
use crate::abilities::rule_capability::RuleCapability;
use crate::models::pet_battle_state::PetBattleState;

/// 虫群突袭按其他虫系队友数量在入场时快照，三个通道各加 15%。
pub struct ChongQunTuXiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChongQunTuXiTrait);
impl Trait for ChongQunTuXiTrait {
    crate::balance::bind_handler!();
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::TeamTypeScaling {
            element: "bug".to_string(),
            per_ally: self.bound_rules().param_f64(219, 0.15),
            channels: vec!["attack".into(), "defense".into(), "speed".into()],
        }]
    }

    fn on_switch_in(&self, ctx: &mut dyn crate::engine::effect_context::EffectContext,
        side: usize, slot: usize, _: crate::abilities::r#trait::EntryType) {
        let count = ctx.count_teammates_with_type(side, slot, "bug");
        ctx.add_trait_buff(side, "虫群突袭", count);
    }

    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if !matches!(stat, "attack" | "defense" | "speed") { return 0.0; }
        pet.trait_buffs.get("虫群突袭").copied().unwrap_or_default() as f64 * self.bound_rules().param_f64(219, 0.15)
    }
}
