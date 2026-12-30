use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::qiao_bian_scope::QiaoBianScope;

/// 换碟 — 自己携带的音波弹 / 音爆 / 金属噪音 / 午夜噪音 / 广播 威力提升，
/// 且这 5 个技能获得**巧变：同系别**。
///
/// 持有精灵：3729（猴脉仔）/ 3730（音碟后）。
///
/// 实现（对齐参考端 `traits/3729_huan_die_trait.dart`）：
/// 1. **威力提升**（固定值，走 `get_fixed_power_modifier` 通道，不写 skillOverrides）：
///    音波弹 +15 / 音爆 +20 / 金属噪音 +20 / 午夜噪音 +5 / 广播 +20（前四个由用户 2026-07-13 确认；
///    广播 = 1.112.0.179 / 2026.10 公告新增，+20 取自 pak BUFFBASE_CONF 2064235 的 params[4]=20，
///    与其余四个的同一结构逐项对照：2064133 金属噪音 20 / 2064134 午夜噪音 5 / 2064135 音波弹 15 /
///    2064136 音爆 20，DBT-ENGINE-055）；
/// 2. **巧变授予**（`get_granted_qiao_bian_scope`，2026-09-21 补全——此前为存根恒 None）：
///    仅当 `my_side_idx == skill_side_idx`（**自己携带**的技能）且技能名 ∈ 上述 5 个时，
///    授予 `special = sameType` 范围；变形目标由引擎按「与原技能同系别」二次筛选
///    （见 `SkillPhaseResolver::apply_qiao_bian`）。与「魔术帽」的区别：换碟只作用于
///    自己的 5 个指定技能，魔术帽作用于双方全部携带技能。
pub struct HuanDieTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HuanDieTrait);

impl HuanDieTrait {
    /// 受换碟影响的 5 个技能名 → 固定威力提升量。
    const POWER_BONUSES: &'static [(&'static str, i32)] = &[
        ("音波弹", 15),
        ("音爆", 20),
        ("金属噪音", 20),
        ("午夜噪音", 5),
        ("广播", 20),
    ];

    /// 巧变范围：同系别（所有受影响技能共享）。
    fn same_type_scope() -> QiaoBianScope {
        QiaoBianScope {
            r#type: None,
            category: None,
            special: Some("sameType".to_string()),
        }
    }
}

impl Trait for HuanDieTrait {
    crate::balance::bind_handler!();
    fn get_fixed_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        match skill.name.as_str() {
            "音波弹" => self.bound_rules().param_i32(891, 15),
            "音爆" => self.bound_rules().param_i32(892, 20),
            "金属噪音" => self.bound_rules().param_i32(893, 20),
            "午夜噪音" => self.bound_rules().param_i32(894, 5),
            "广播" => self.bound_rules().param_i32(895, 20),
            _ => 0,
        }
    }

    fn get_granted_qiao_bian_scope(
        &self,
        _state: &BattleState,
        my_side_idx: usize,
        skill_side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<QiaoBianScope> {
        // 仅自己携带的指定技能（不影响敌方技能——与魔术帽的区别）
        if my_side_idx != skill_side_idx {
            return None;
        }
        if !Self::POWER_BONUSES
            .iter()
            .any(|(name, _)| *name == skill.name.as_str())
        {
            return None;
        }
        Some(Self::same_type_scope())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn power_bonuses_match_reference() {
        let state = BattleState::default();
        let trait_ = HuanDieTrait;
        for (name, bonus) in HuanDieTrait::POWER_BONUSES {
            assert_eq!(
                trait_.get_fixed_power_modifier(&state, 0, &skill(name)),
                *bonus,
                "{} 的固定威力提升应为 +{}",
                name,
                bonus
            );
        }
        assert_eq!(
            trait_.get_fixed_power_modifier(&state, 0, &skill("音波")),
            0,
            "非指定技能不得提升"
        );
    }

    #[test]
    fn grants_same_type_scope_only_for_own_affected_skills() {
        let state = BattleState::default();
        let trait_ = HuanDieTrait;

        // 自己携带的指定技能 → 授予 sameType
        let granted = trait_
            .get_granted_qiao_bian_scope(&state, 0, 0, &skill("音波弹"))
            .expect("应授予巧变范围");
        assert_eq!(granted.special.as_deref(), Some("sameType"));
        assert!(granted.r#type.is_none() && granted.category.is_none());
        // 1.112.0.179 / 2026.10 公告新增「广播」（+20，pak BUFFBASE_CONF 2064235 params[4]）
        let granted_broadcast = trait_
            .get_granted_qiao_bian_scope(&state, 0, 0, &skill("广播"))
            .expect("广播应授予巧变范围");
        assert_eq!(granted_broadcast.special.as_deref(), Some("sameType"));
        assert_eq!(trait_.get_fixed_power_modifier(&state, 0, &skill("广播")), 20);

        // 自己携带但不在名单内 → 不授予
        assert!(
            trait_
                .get_granted_qiao_bian_scope(&state, 0, 0, &skill("撞击"))
                .is_none(),
            "非名单技能不得授予"
        );

        // 敌方技能（my_side != skill_side）→ 不授予（与魔术帽的区别）
        assert!(
            trait_
                .get_granted_qiao_bian_scope(&state, 0, 1, &skill("音波弹"))
                .is_none(),
            "换碟不影响敌方技能"
        );
    }
}
