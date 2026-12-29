use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 留学生 — 全技能能耗+2。
pub struct LiuXueShengTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LiuXueShengTrait);
impl Trait for LiuXueShengTrait {
    crate::balance::bind_handler!();
    fn get_self_cost_increase(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> i32 { self.bound_rules().param_i32(649, 2) }
}
