use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 盲从 — 非幻系技能能耗-2。
pub struct MangCongTrait;
impl Trait for MangCongTrait {
    fn get_self_cost_increase(&self, _state: &BattleState, _side_idx: usize, skill: &BattleSkillSpec) -> i32 {
        if skill.r#type != "phantom" { -2 } else { 0 }
    }
}