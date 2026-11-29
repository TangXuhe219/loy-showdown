use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;

/// 技能预览计算器。
///
/// 用于在玩家选择技能前，预览技能伤害/效果。
pub struct SkillPreviewCalculator;

impl SkillPreviewCalculator {
    /// 计算技能预览伤害。
    pub fn preview_damage(&self, _state: &BattleState, _side_idx: usize, _skill_idx: usize) -> DamageResult {
        // 骨架实现
        DamageResult::new(0, 0, 0, 1.0, 1, 0)
    }
}