use super::skill_choice::SkillChoice;

/// 战斗行动枚举。
///
/// 对应玩家在回合中可选择的操作：
/// - 使用技能（可附带共鸣魔法）
/// - 换人（可附带共鸣魔法）
/// - 仅使用共鸣魔法（不执行其他行动）
/// - 等待（什么都不做；0 能耗、无任何效果）
///
/// 另承载**动作槽位全域枚举 v1**（[action_slot]，ADR-137 D-A2 冻结）——
/// teacher/student 训练契约的固定槽位表，真源在引擎侧（L1-016/L1-018）。
#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum BattleAction {
    /// 使用技能。
    UseSkill {
        /// 技能在 runtimeSkills 中的索引。
        skill_index: usize,
        /// 是否同时使用共鸣魔法。
        use_resonance: bool,
        /// 选择技能的分支（明/暗）。
        skill_choice: Option<SkillChoice>,
    },
    /// 换人。
    SwitchPet {
        /// 目标精灵索引。
        pet_index: usize,
        /// 是否同时使用共鸣魔法。
        use_resonance: bool,
    },
    /// 仅使用共鸣魔法（不执行其他行动）。
    ResonanceOnly,
    /// 等待（什么都不做）。
    ///
    /// 语义（用户 2026-10-31 裁定）：0 能耗、**固定能耗**（不受能耗增减影响）、
    /// 无任何效果（复用既有 `NoSkillEffect` 注册名「等待」的空实现）。
    /// 仅在**眩晕**（[crate::models::status_effect::StatusType::Stun] 层数 > 0）时由
    /// 合法动作生成器产出——眩晕禁的是技能，不是行动本身；非眩晕方不生成。
    Wait,
}

// ───────────────── 动作槽位全域枚举 v1（ADR-137 D-A2，冻结） ─────────────────
//
// 目的：teacher 标签的 candidates 是变长集合（ActionPruner 裁剪后），student 的
// policy/advantage 头需要**固定槽位**输出才能跨样本对齐与推理期掩码。本表 = 槽位
// 布局的单一真相源（引擎侧；Python 训练侧 / 未来 wasm·FFI 推理侧只消费不复制）。
//
// 布局（v1，禁原位改——变更走 v2 并整版重生成标签）：
// - 技能段 [0, 48)：slot = skill_index×6 + (use_resonance as u8)×3 + choice 档
//   （None=0 / Light=1 / Dark=2），skill_index < 8；
// - 换人段 [48, 60)：slot = 48 + pet_index×2 + (use_resonance as u8)，pet_index < 6；
// - 仅共鸣：slot = 60。合计 [ACTION_SLOT_COUNT] = 61。
//
// 越界（技能 ≥8 / 换人槽 ≥6）：返回 None——调用方（teacher 采样器）落 slot=null，
// 样本保留、训练侧弃用该样本（不猜不造，L1-019）。

/// 槽位表覆盖的技能索引上限（skill_index < 8；现行携带面 4、图鉴学习面上限 7，取 8 留余量）。
pub const ACTION_SLOT_MAX_SKILLS: usize = 8;
/// 槽位表覆盖的换人槽上限（pet_index < 6；覆盖 6v6/3v3 全队列形态）。
pub const ACTION_SLOT_MAX_PETS: usize = 6;
/// 技能段大小（= 换人段基址）。
pub const ACTION_SLOT_SKILL_SPAN: u16 = (ACTION_SLOT_MAX_SKILLS * 6) as u16;
/// 仅共鸣魔法动作的槽位（技能段 48 + 换人段 12 之后）。
pub const ACTION_SLOT_RESONANCE_ONLY: u16 =
    ACTION_SLOT_SKILL_SPAN + (ACTION_SLOT_MAX_PETS * 2) as u16;
/// 槽位全域大小：技能 8×2(共鸣)×3(无/明/暗)=48 + 换人 6×2=12 + 仅共鸣 1 = 61。
pub const ACTION_SLOT_COUNT: u16 = ACTION_SLOT_RESONANCE_ONLY + 1;

/// 动作 → 固定槽位索引（v1 布局）。越界返回 None（见模块注释）。
pub fn action_slot(action: &BattleAction) -> Option<u16> {
    match action {
        BattleAction::UseSkill { skill_index, use_resonance, skill_choice } => {
            if *skill_index >= ACTION_SLOT_MAX_SKILLS {
                return None;
            }
            let choice = match skill_choice {
                None => 0u16,
                Some(SkillChoice::Light) => 1,
                Some(SkillChoice::Dark) => 2,
            };
            Some(
                (*skill_index as u16) * 6
                    + (*use_resonance as u16) * 3
                    + choice,
            )
        }
        BattleAction::SwitchPet { pet_index, use_resonance } => {
            if *pet_index >= ACTION_SLOT_MAX_PETS {
                return None;
            }
            Some(ACTION_SLOT_SKILL_SPAN + (*pet_index as u16) * 2 + (*use_resonance as u16))
        }
        BattleAction::ResonanceOnly => Some(ACTION_SLOT_RESONANCE_ONLY),
        // `Wait` 无 v1 槽位：61 槽已按 ADR-137 D-A2 冻结且**全部**被技能/换人/仅共鸣
        // 占满（见 injective_within_domain），新增槽位 = 扩 policy 头维度 = 槽布局变更，
        // 须走 v2 整版重生成标签。故此处返回 None（与越界同语义：样本保留、
        // 训练侧弃用该样本，不猜不造，L1-019）。
        BattleAction::Wait => None,
    }
}

#[cfg(test)]
mod action_slot_tests {
    use super::*;

    /// v1 冻结向量：代表性组合的槽位值逐个锁定（布局变更须走 v2，此测试即守卫）。
    #[test]
    fn frozen_v1_layout() {
        use SkillChoice::{Dark, Light};
        // 技能段：skill_index×6 + res×3 + choice。
        assert_eq!(action_slot(&BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None }), Some(0));
        assert_eq!(action_slot(&BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: Some(Light) }), Some(1));
        assert_eq!(action_slot(&BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: Some(Dark) }), Some(2));
        assert_eq!(action_slot(&BattleAction::UseSkill { skill_index: 0, use_resonance: true, skill_choice: None }), Some(3));
        assert_eq!(action_slot(&BattleAction::UseSkill { skill_index: 3, use_resonance: false, skill_choice: None }), Some(18));
        assert_eq!(action_slot(&BattleAction::UseSkill { skill_index: 7, use_resonance: true, skill_choice: Some(Dark) }), Some(47));
        // 换人段：48 + pet_index×2 + res。
        assert_eq!(action_slot(&BattleAction::SwitchPet { pet_index: 0, use_resonance: false }), Some(48));
        assert_eq!(action_slot(&BattleAction::SwitchPet { pet_index: 5, use_resonance: true }), Some(59));
        // 仅共鸣。
        assert_eq!(action_slot(&BattleAction::ResonanceOnly), Some(60));
        assert_eq!(ACTION_SLOT_COUNT, 61);
    }

    /// 越界 → None（不猜不造）。
    #[test]
    fn out_of_range_returns_none() {
        assert_eq!(
            action_slot(&BattleAction::UseSkill { skill_index: ACTION_SLOT_MAX_SKILLS, use_resonance: false, skill_choice: None }),
            None
        );
        assert_eq!(
            action_slot(&BattleAction::SwitchPet { pet_index: ACTION_SLOT_MAX_PETS, use_resonance: false }),
            None
        );
    }

    /// 单射性：域内全组合（8 技能×2 共鸣×3 分支 + 6 换人×2 + 1）两两槽位互异。
    #[test]
    fn injective_within_domain() {
        let mut seen = std::collections::HashSet::new();
        let mut total = 0usize;
        for si in 0..ACTION_SLOT_MAX_SKILLS {
            for &res in &[false, true] {
                for sc in [None, Some(SkillChoice::Light), Some(SkillChoice::Dark)] {
                    let slot = action_slot(&BattleAction::UseSkill { skill_index: si, use_resonance: res, skill_choice: sc }).unwrap();
                    assert!(slot < ACTION_SLOT_COUNT);
                    assert!(seen.insert(slot), "技能槽位冲突: {slot}");
                    total += 1;
                }
            }
        }
        for pi in 0..ACTION_SLOT_MAX_PETS {
            for &res in &[false, true] {
                let slot = action_slot(&BattleAction::SwitchPet { pet_index: pi, use_resonance: res }).unwrap();
                assert!(slot < ACTION_SLOT_COUNT);
                assert!(seen.insert(slot), "换人槽位冲突: {slot}");
                total += 1;
            }
        }
        assert!(seen.insert(ACTION_SLOT_RESONANCE_ONLY));
        total += 1;
        assert_eq!(total, ACTION_SLOT_COUNT as usize);
    }
}