use super::super::r#trait::Trait;

/// 消波块 — 携带的水系技能数量使地系技能能耗降低（被动型）。
///
/// 效果由 [PetBattleState.totalCostReduction] 通过 spec.traitName 直接查询，
/// 本类不实现任何触发逻辑。详见 Flutter 端文档注释。
///
/// 实际实现效果：
/// - 类型：被动型能耗减免（不依赖 traitBuffs 累积，不依赖 onSwitchIn 触发）
/// - 触发条件：持有者使用地系技能（skill.type == 'ground'）
/// - 效果：有效能耗 -（携带的水系技能数量），每携带1个水系技能减免1点
/// - 实现位置：[PetBattleState.totalCostReduction] 通过 spec.traitName 直接查询
pub struct XiaoBoKuaiTrait;

impl XiaoBoKuaiTrait {
    /// 统计携带技能中水系数量（含首领化授予的 extra_skills 不在 spec 内，同 Dart 口径）。
    fn water_skill_count(pet: &crate::models::pet_battle_state::PetBattleState) -> i32 {
        pet.spec
            .skills
            .iter()
            .filter(|s| s.r#type == "water")
            .count() as i32
    }
}

impl Trait for XiaoBoKuaiTrait {
    /// 官方文本「每携带1个水系技能进入战斗，地系技能能耗-1」：被动型，
    /// 仅地系技能生效，减免量 = 携带水系技能数。
    /// 消费点：技能阶段 `get_self_cost_increase`（返回负值 = 减免）。
    fn get_self_cost_increase(
        &self,
        state: &crate::models::battle_state::BattleState,
        side_idx: usize,
        skill: &crate::models::battle_skill_spec::BattleSkillSpec,
    ) -> i32 {
        if skill.r#type != "ground" {
            return 0;
        }
        let pet = state.sides[side_idx].current_pet();
        -Self::water_skill_count(pet)
    }
}