use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 血型吸引 — 敌方每携带1种系别的技能，技能威力+10（固定值）。
pub struct XueXingXiYinTrait;
impl Trait for XueXingXiYinTrait {
    fn get_fixed_power_modifier(&self, state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> i32 {
        let enemy = state.sides[1 - _side_idx].current_pet();
        let type_count: usize = enemy.spec.skills.iter().map(|s| &s.r#type).collect::<std::collections::HashSet<_>>().len();
        type_count as i32 * 10
    }
}