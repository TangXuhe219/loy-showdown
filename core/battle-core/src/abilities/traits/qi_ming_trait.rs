use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 齐鸣 — 虫鸣威力+20，虫系技能获得巧变：虫鸣。
pub struct QiMingTrait;
impl Trait for QiMingTrait {
    fn get_fixed_power_modifier(&self, _state: &BattleState, _side_idx: usize, skill: &BattleSkillSpec) -> i32 {
        if skill.name == "虫鸣" { 20 } else { 0 }
    }
}