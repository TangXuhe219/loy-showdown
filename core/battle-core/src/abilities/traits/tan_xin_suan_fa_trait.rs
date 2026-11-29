use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 贪心算法 ?1号位传动1，使用后敌方6层灼烧?
pub struct TanXinSuanFaTrait;
impl Trait for TanXinSuanFaTrait {
    fn get_transmission_overrides(&self, _state: &BattleState, _side_idx: usize) -> Option<std::collections::HashMap<i32, i32>> {
        let mut map = std::collections::HashMap::new(); map.insert(0, 1); Some(map)
    }
    fn on_after_skill_damage(&self, _ctx: &mut dyn EffectContext, _attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {}
}