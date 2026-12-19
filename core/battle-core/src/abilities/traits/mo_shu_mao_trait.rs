use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::qiao_bian_scope::QiaoBianScope;

/// 魔术帽 — 在场时，场上**双方**携带的技能获得**巧变：同系别**。
///
/// 持有精灵：3683 / 3684。
///
/// 实现（对齐参考端 `traits/3683_mo_shu_mao_trait.dart`，2026-09-21 补全——
/// 此前为存根恒 None）：
/// - 无技能名限制、无方限制：无论 `my_side_idx` 与 `skill_side_idx` 是否相同，
///   一律返回 `special = sameType` 范围；
/// - 「在场时」语义由查询机制自动满足——`TraitAwareHooks::get_granted_qiao_bian_scope`
///   只查询**当前在场精灵**的特性，魔术帽精灵换下后其授予自动消失；
/// - 聚能（通用状态技能）不参与巧变：由引擎在触发处统一排除
///   （`SkillPhaseResolver::apply_qiao_bian`）。
pub struct MoShuMaoTrait;

impl MoShuMaoTrait {
    /// 巧变范围：同系别（双方全部技能共享）。
    fn same_type_scope() -> QiaoBianScope {
        QiaoBianScope {
            r#type: None,
            category: None,
            special: Some("sameType".to_string()),
        }
    }
}

impl Trait for MoShuMaoTrait {
    fn get_granted_qiao_bian_scope(
        &self,
        _state: &BattleState,
        _my_side_idx: usize,
        _skill_side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<QiaoBianScope> {
        // 影响双方全部携带技能：不按方、不按技能名过滤（与「换碟」的区别）
        Some(Self::same_type_scope())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            r#type: "fire".to_string(),
            category: "magical".to_string(),
            ..Default::default()
        }
    }

    /// 双方、任意技能都应获得 sameType 范围（换碟只给自己的 5 个指定技能：音波弹/音爆/金属噪音/午夜噪音/广播）。
    #[test]
    fn grants_same_type_scope_for_both_sides_any_skill() {
        let state = BattleState::default();
        let trait_ = MoShuMaoTrait;
        for (my_side, skill_side) in [(0usize, 0usize), (0, 1), (1, 0), (1, 1)] {
            let granted = trait_
                .get_granted_qiao_bian_scope(&state, my_side, skill_side, &skill("任意技能"))
                .unwrap_or_else(|| panic!("({}, {}) 应授予巧变范围", my_side, skill_side));
            assert_eq!(granted.special.as_deref(), Some("sameType"));
            assert!(granted.r#type.is_none() && granted.category.is_none());
        }
    }
}
