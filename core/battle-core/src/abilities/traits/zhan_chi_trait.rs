use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 展翅 — 普通系→翼系，后手时受伤+25%。
pub struct ZhanChiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhanChiTrait);
impl Trait for ZhanChiTrait {
    crate::balance::bind_handler!();
    fn get_skill_type_override(&self, _state: &BattleState, _attacker_idx: usize, skill: &BattleSkillSpec) -> Option<String> {
        if skill.r#type == "normal" { Some("flying".to_string()) } else { None }
    }
    fn get_incoming_damage_modifier(&self, state: &BattleState, defender_idx: usize, _attack_type: &str, source: DamageSource, _effective_cost: i32) -> f64 {
        if source == DamageSource::MainSkill && state.phase_context.current_skill_first_idx != Some(defender_idx) { self.bound_rules().param_f64(122, 1.25) } else { 1.0 }
    }
}
