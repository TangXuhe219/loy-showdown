//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 2 个技能效果官方名：
//! - 官方名「散手」，种子库 skill_uid=8df4dc7d8bacd5a9。
//! - 官方名「追打」，种子库 skill_uid=6cf861011e09d514。
use crate::abilities::skill_effect::SkillEffect;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
/// 应对固定连击 — 应对成功时连击次数覆写为固定值。
pub struct CounterFixedHitCountSkillEffect(pub i32);
impl SkillEffect for CounterFixedHitCountSkillEffect {
    fn get_counter_success_hit_count(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec, _original_hit_count: i32) -> i32 { self.0 }
}