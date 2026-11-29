//! 身份锚点（勿以拼音文件名猜技能名）：官方名「鸩毒」，种子库 skill_uid=806264409c35e824。
use crate::abilities::skill_effect::SkillEffect;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::status_effect::StatusType;

/// 鸩毒 — 应对成功时每层敌方中毒 +40 固定威力。
///
/// Dart 语义（counter_power_skill_effects.dart `ZhenDuCounterSkillEffect`）：
/// - 钩子：getCounterSuccessFixedPowerBonus（应对成功时动态查询）
/// - 效果：固定威力加成 = 40 × 防守方当前中毒层数（StatusType.poison）
/// - 无中毒层数时加成为 0（仅基础威力，应对成功但无额外加成）
/// - 通道：traitFixedPowerDelta（在百分比修正之前应用：
///   effectivePower = (basePower + fixedPowerDelta) × (1 + powerPercentDelta) × ...）
///
/// 数值注记：2026-07-25 Dart 修订每层加成从 +20 提升到 +40，按 Dart 现行实现取 40
/// （Rust 空桩旧注释"+20"已过时）。
pub struct ZhenDuSkillEffect;
impl SkillEffect for ZhenDuSkillEffect {
    fn get_counter_success_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let defender_idx = state.opponent_index(attacker_idx);
        let poison_stacks = state.sides[defender_idx]
            .current_pet()
            .status_effects
            .iter()
            .find(|s| s.r#type == StatusType::Poison)
            .map(|s| s.stacks)
            .unwrap_or(0);
        40 * poison_stacks
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::status_effect::StatusEffect;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn bonus_scales_with_defender_poison_stacks() {
        let effect = ZhenDuSkillEffect;
        let skill = BattleSkillSpec::default();

        // 负例：防守方无中毒 → 加成 0
        let state = create_test_battle_state();
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state, 0, &skill), 0);

        // 防守方 3 层中毒 → +120
        let mut state3 = create_test_battle_state();
        state3.sides[1].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 3,
            parasited_by: None,
        });
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state3, 0, &skill), 120);

        // 1 层 → +40
        let mut state1 = create_test_battle_state();
        state1.sides[1].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 1,
            parasited_by: None,
        });
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state1, 0, &skill), 40);
    }

    #[test]
    fn own_poison_stacks_do_not_count() {
        let effect = ZhenDuSkillEffect;
        let skill = BattleSkillSpec::default();
        // 负例：中毒在攻击方自己身上（防守方无）→ 加成 0
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 5,
            parasited_by: None,
        });
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&state, 0, &skill), 0);

        // 非中毒状态（灼烧）不计入
        let mut burn_state = create_test_battle_state();
        burn_state.sides[1].current_pet_mut().status_effects.push(StatusEffect {
            r#type: StatusType::Burn,
            stacks: 4,
            parasited_by: None,
        });
        assert_eq!(effect.get_counter_success_fixed_power_bonus(&burn_state, 0, &skill), 0);
    }
}
