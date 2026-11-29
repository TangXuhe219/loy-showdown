use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 完全偏振 — 抵抗自己携带技能系别的攻击伤害（不论原本是否克制）。
///
/// 无状态、const 构造。纯查询型特性，不依赖 traitBuffs 层数存储。
pub struct QuanBianZhenTrait;

impl QuanBianZhenTrait {
    /// 覆盖后的属性克制倍率：0.5（按"抵抗"计算）。
        const RESIST_MODIFIER: f64 = 0.5;
}

impl Trait for QuanBianZhenTrait {
    fn get_type_modifier_override(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _original_modifier: f64,
    ) -> Option<f64> {
        // 查询防御方携带技能的系别集合（含本系技能）
        let defender = state.sides[defender_idx].current_pet();
        let carried_types: std::collections::HashSet<&str> =
            defender.spec.skills.iter().map(|s| s.r#type.as_str()).collect();

        // 攻击方技能系别 ∈ 防御方携带技能系别集合 → 按抵抗计算
        if carried_types.contains(skill.r#type.as_str()) {
            Some(Self::RESIST_MODIFIER)
        } else {
            None
        }
    }
}