use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 无差别过滤 — 在场时所有精灵连击数固定为2。
///
/// 纯被动光环型：getHitCountOverride 返回固定值。
pub struct WuChaBieGuoLvTrait;

impl Trait for WuChaBieGuoLvTrait {
    fn get_hit_count_override(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<i32> {
        Some(2)
    }
}