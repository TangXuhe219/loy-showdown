use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 强制过滤 — 在场时所有精灵连击数固定为1（官方文本口径；固定为2 的是「无差别过滤」）。
pub struct QiangZhiGuoLvTrait;
impl Trait for QiangZhiGuoLvTrait {
    fn get_hit_count_override(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> Option<i32> { Some(1) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixes_hit_count_to_one() {
        let state = BattleState::default();
        let skill = BattleSkillSpec {
            is_combo: true,
            max_hits: Some(4),
            ..Default::default()
        };
        assert_eq!(
            QiangZhiGuoLvTrait.get_hit_count_override(&state, 0, &skill),
            Some(1),
            "官方文本：所有精灵连击数固定为1"
        );
    }
}