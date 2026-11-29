//! 通用技能（`is_common`）——目前**仅「聚能」一项**（用户口径 2026-09-21）。
//!
//! 语义（对齐参考端 core 层注入，`battle_state_initializer.dart` 的
//! `_kGatherEnergyCoreSkill` / `battle_server` 的 `_kGatherEnergySkill`）：
//! - 聚能是**所有精灵自带**的通用状态技能，**不在** `skills` 数据表里、也不属于
//!   精灵携带的 4 个技能槽（不参与传动：只在 `extra_skills`，`spec.skills` 恒 4 条）；
//! - 0 能耗、0 威力、普通系、状态技；效果 = 回复 5 点能量（`GatherEnergySkillEffect`）；
//! - `is_common = true`：让「复写 / 借用 / 取念」技能复制池与「多人宿舍 / 夺目」授予池
//!   通过 `if s.is_common` 正确排除它（通用技能不属于精灵技能体系，不应被复制/授予）；
//! - 能耗免疫：通用技能固定能耗，不受任何能耗修正影响（见
//!   `SkillPhaseResolver::execute_skill_for_side` 的 is_common 早退）。
//!
//! 注入点：[`PetBattleState::new`]（开局/换人/对局补槽共用同一构造），
//! 故本地对战（WASM/FFI）、联机对战（服务端 convert）与 AI 会话一次性推理
//! **全部**自动获得聚能，无需各端自行拼装（L1-016 / L1-018 单点）。

use crate::models::battle_skill_spec::BattleSkillSpec;

/// 通用技能名（引擎多处按名判定：聚能不受能量/冷却/槽位限制，蓄力锁定的唯一例外）。
pub const GATHER_ENERGY_NAME: &str = "聚能";

/// 聚能技能规格（引擎内建，非数据表行）。
///
/// - `id` 与 `name` 同为「聚能」（Rust 的 `skill_overrides` / `released_swift_skill_names`
///   等以技能名为键，保持与既有代码一致）；
/// - `energy_cost = 0`：与 Dart `_kGatherEnergyCoreSkill` 一致（且 is_common 免疫修正）；
/// - `is_common = true`：通用技能标记（见模块注释）。
pub fn gather_energy_skill() -> BattleSkillSpec {
    BattleSkillSpec {
        id: GATHER_ENERGY_NAME.to_string(),
        name: GATHER_ENERGY_NAME.to_string(),
        power: 0,
        r#type: "normal".to_string(),
        category: "status".to_string(),
        priority: 0,
        energy_cost: 0,
        is_common: true,
        ..Default::default()
    }
}

/// 是否为通用技能（当前仅聚能；数据表无该技能，故按名判定等价于按 `is_common`）。
pub fn is_common_skill(skill: &BattleSkillSpec) -> bool {
    skill.is_common
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gather_energy_spec_matches_reference() {
        let s = gather_energy_skill();
        assert_eq!(s.name, GATHER_ENERGY_NAME);
        assert_eq!(s.id, GATHER_ENERGY_NAME);
        assert_eq!(s.power, 0);
        assert_eq!(s.energy_cost, 0, "聚能 0 能耗");
        assert_eq!(s.r#type, "normal");
        assert!(s.is_status(), "聚能是状态技能");
        assert!(s.is_common, "聚能是通用技能（复制/授予池据此排除）");
    }
}
