use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 齐鸣 — 虫鸣威力+20，虫系技能获得巧变：虫鸣。
pub struct QiMingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub QiMingTrait);
impl Trait for QiMingTrait {
    crate::balance::bind_handler!();
    fn get_fixed_power_modifier(&self, _state: &BattleState, _side_idx: usize, skill: &BattleSkillSpec) -> i32 {
        if skill.name == "虫鸣" { self.bound_rules().param_i32(236, 20) } else { 0 }
    }
}
