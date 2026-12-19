//! 观测可见性 → `encode_observed` 曝光快照（ADR-487 / ADR-505 单点）。
//!
//! ## 当前实际实现效果
//! - 只映射「敌方已公开施放的技能槽位」（`ObservedVisibility.enemy_revealed_skill_slots`
//!   → `[侧][宠槽 0..9][前4技能槽]` 布尔位图）；不读隐藏真值（L1-020 / ADR-140）。
//! - 未知槽位/越界槽位保持 `false`（哨兵降级）；`side > 1` 返回全 `false`。
//! - 纯函数、无平台依赖（未随 sqlite feature 门控）；供 `advisor_eval`（重放曝光映射）、
//!   `style_probe`/`style_cross_play`（teacher 轨迹特征）与 `student_policy`（行为闸 agent）
//!   同口径复用。

use battle_ai::perception::belief::snapshot::ObservedVisibility;

/// 从 `ObservedVisibility` 构造 `StateEncoder::encode_observed` 同构曝光快照。
pub fn reveals_from_visibility(
    side: usize,
    vis: &ObservedVisibility,
) -> [[[bool; 4]; 9]; 2] {
    let mut reveals = [[[false; 4]; 9]; 2];
    if side > 1 {
        return reveals;
    }
    let enemy = 1 - side;
    for (&slot, faces) in &vis.enemy_revealed_skill_slots {
        if slot >= 9 {
            continue;
        }
        for (&face, _) in faces {
            if face < 4 {
                reveals[enemy][slot][face] = true;
            }
        }
    }
    reveals
}
