use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 嫁祸 — 每失去 25% 生命，连击数 +2。
///
/// 独立于增益状态连击数，纯 HP 比例动态判定。
/// 基础连击数取自技能自身（通过默认 getHitCount），
/// 本特性在此基础上按丢失 HP 区间累加。
pub struct JiaHuoTrait;

impl JiaHuoTrait {
    /// 每完整丢失一个 25% HP 区间所增加的连击数。
        const EXTRA_HITS_PER_INTERVAL: i32 = 2;
}

impl Trait for JiaHuoTrait {
    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = state.sides[side_idx].current_pet();
        let max_hp = pet.max_hp;
        let current_hp = pet.current_hp;

        // 技能基础连击数
        let base_hit_count = pet.spec.skills.len() as i32; // fallback

        // 防御：maxHp 不应为 0
        if max_hp <= 0 {
            return base_hit_count;
        }

        // 纯整数运算：lostHp * 4 / maxHp → floor → 完整 25% 区间数
        let lost_hp = max_hp - current_hp;
        let num_intervals = (lost_hp * 4) / max_hp;

        if num_intervals <= 0 {
            return base_hit_count;
        }

        base_hit_count + num_intervals * Self::EXTRA_HITS_PER_INTERVAL
    }
}