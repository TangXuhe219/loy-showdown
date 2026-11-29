use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::buff::{BuffEntry, BuffKey, BuffType};
use crate::models::buff::BuffPolarity;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::status_effect::StatusType;

/// 技能效果辅助函数集合。
///
/// 对应 Dart 端的 [SkillEffectHelpers]，提供通用的状态附加、属性变化等操作。
pub struct SkillEffectHelpers;

impl SkillEffectHelpers {
    /// 施加能力阶段 buff（写入 [PetBattleState.buffs]）。
    ///
    /// 使用统一的 [BuffKey::Typed] + 有符号 stacks 表示。
    /// 每层 = 10% 属性增减（洛克王国层数叠加系统）。
    /// 例外：速度每层 ±10 固定速度值，威力每层 ±10 固定技能威力值。
    ///
    /// [pet] 目标精灵
    /// [stat] 属性名（'attack'/'magicAttack'/'defense'/'magicDefense'/'speed'/'power'）
    /// [delta] 变化层数（正数=增益，负数=减益）
    ///
    /// 自动记录日志（通过 state.add_log）。
    pub fn apply_stat_buff(state: &mut BattleState, pet: &mut PetBattleState, stat: &str, delta: i32) {
        if delta == 0 {
            return;
        }

        // 萌芽印记（CORR-BATTLE-012 接线，对齐 Dart applyStatBuff：官方
        // desc_3012「获得增益时，会额外获得1层」/层）：获得**正面能力等级**
        // 增益（6 种 stat，吸血等非等级通道除外）时，实际施加层数额外
        // +萌芽印记层数；萌芽自身不增不减。
        let mut delta = delta;
        if delta > 0
            && matches!(
                stat,
                "attack" | "magicAttack" | "defense" | "magicDefense" | "speed" | "power" | "vampirism"
            )
        {
            let bonus = Self::get_sprout_bonus(state, pet);
            if bonus > 0 {
                delta += bonus;
                state.add_log(format!("    [萌芽印记] 增益额外 +{bonus} 层"));
            }
        }

        let stat_label = match stat {
            "attack" => "物攻",
            "magicAttack" => "魔攻",
            "defense" => "物防",
            "magicDefense" => "魔防",
            "speed" => "速度",
            "power" => "技能威力",
            _ => stat,
        };
        let direction = if delta > 0 { "提升" } else { "下降" };

        // 记录日志
        state.add_log(format!("    → {}{} {} 层", stat_label, direction, delta.abs()));

        // 将 stat 名映射为 BuffType
        let buff_type = match stat {
            "attack" => BuffType::Attack,
            "magicAttack" => BuffType::MagicAttack,
            "defense" => BuffType::Defense,
            "magicDefense" => BuffType::MagicDefense,
            "speed" => BuffType::Speed,
            "power" => BuffType::Power,
            // 吸血：每层 +10%（与 EffectContext::apply_buff 同键表）
            "vampirism" => BuffType::Vampirism,
            _ => return,
        };

        // 构建 BuffKey
        let key = BuffKey::Typed {
            buff_type,
            halved: false,
            source: None,
            from_trait: false,
        };

        // 更新 buffs（有符号叠加）
        let existing = pet.buffs.get(&key).map(|e| e.stacks).unwrap_or(0);
        let new_stacks = existing + delta;

        if new_stacks == 0 {
            pet.buffs.remove(&key);
        } else {
            let polarity = if new_stacks > 0 {
                BuffPolarity::Positive
            } else {
                BuffPolarity::Negative
            };
            pet.buffs.insert(
                key,
                BuffEntry {
                    stacks: new_stacks,
                    polarity,
                    parasite_source: None,
                    duration: None,
                },
            );
        }
    }

    /// 施加异常状态并产出日志。
    ///
    /// [stacks] <= 0 时直接返回（无操作）。
    /// 同类型叠加：已有该状态时层数累加，否则新增。
    /// 自动记录日志。
    ///
    /// [parasited_by] 仅对 [StatusType::Parasite] 有意义：指定寄生者精灵 ID。
    pub fn add_status(
        state: &mut BattleState,
        pet: &mut PetBattleState,
        status_type: StatusType,
        stacks: i32,
        parasited_by: Option<String>,
    ) {
        if stacks <= 0 {
            return;
        }

        // 查找是否已有该状态
        let existing = pet
            .status_effects
            .iter_mut()
            .find(|s| s.r#type == status_type);

        if let Some(existing) = existing {
            // 已有该状态，累加层数
            existing.stacks += stacks;
            // 更新寄生者 ID
            if let Some(pid) = parasited_by {
                existing.parasited_by = Some(pid);
            }
        } else {
            // 新增状态
            pet.status_effects.push(crate::models::status_effect::StatusEffect {
                r#type: status_type,
                stacks,
                parasited_by,
            });
        }

        // 记录日志
        let label = match status_type {
            StatusType::Poison => "中毒",
            StatusType::Burn => "灼烧",
            StatusType::Freeze => "冻结",
            StatusType::Parasite => "寄生",
            StatusType::Stun => "眩晕",
            StatusType::Paralysis => "麻痹",
        };
        state.add_log(format!("    → 获得 {} 层{}", stacks, label));
    }

    /// 获取技能的有效能耗（含特性/印记减免）。
    ///
    /// 基础实现：energy_cost - totalCostReduction，不低于 0。
    /// 实际实现应查询 [AbilityHooks] 的能耗修正通道。
    pub fn effective_cost(
        _pet: &PetBattleState,
        skill: &BattleSkillSpec,
        _state: &BattleState,
        _side_idx: usize,
    ) -> i32 {
        let base = skill.energy_cost;
        // 简化实现：仅返回基础能耗
        // 实际应计算：base + totalCostIncrease - totalCostReduction - wetStacks
        base.max(0)
    }

    /// 获取技能的有效威力（含特性/印记加成）。
    ///
    /// 基础实现：basePower + fixedPowerDelta，不低于 0。
    /// 实际实现应查询 [AbilityHooks] 的威力修正通道。
    pub fn effective_power(
        _pet: &PetBattleState,
        skill: &BattleSkillSpec,
        _state: &BattleState,
        _side_idx: usize,
    ) -> i32 {
        let base = skill.power;
        // 简化实现：仅返回基础威力
        // 实际应计算：base + fixedPowerDelta，然后乘以 (1 + powerPercentDelta) 等
        base.max(0)
    }

    /// 获取萌芽印记的额外层数加成。
    ///
    /// 萌芽印记：获得正面增益时，该增益额外+萌芽印记层数层。
    /// 原为「返回 0」的占位桩（CORR-BATTLE-012 审计定名为半接线），
    /// 现接真实现：对齐 Dart `getSproutBonus`——按 spec.id 定位精灵
    /// 所在方，返回该方萌芽印记层数（0 = 无印记/不在场上）。
    pub fn get_sprout_bonus(state: &BattleState, pet: &PetBattleState) -> i32 {
        for side in &state.sides {
            if side.current_pet().spec.id == pet.spec.id {
                return side.stacks_of(crate::models::team_mark::MarkType::Sprout);
            }
        }
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleState;
    use crate::models::pet_battle_state::PetBattleState;
    use crate::models::status_effect::StatusEffect;

    fn make_test_pet() -> PetBattleState {
        PetBattleState::default()
    }

    fn make_test_state() -> BattleState {
        BattleState::default()
    }

    #[test]
    fn test_apply_stat_buff_positive() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        SkillEffectHelpers::apply_stat_buff(&mut state, &mut pet, "attack", 5);
        let key = BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: None,
            from_trait: false,
        };
        assert_eq!(pet.buffs.get(&key).map(|e| e.stacks), Some(5));
    }

    #[test]
    fn test_apply_stat_buff_negative() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        SkillEffectHelpers::apply_stat_buff(&mut state, &mut pet, "defense", -3);
        let key = BuffKey::Typed {
            buff_type: BuffType::Defense,
            halved: false,
            source: None,
            from_trait: false,
        };
        assert_eq!(pet.buffs.get(&key).map(|e| e.stacks), Some(-3));
    }

    #[test]
    fn test_apply_stat_buff_zero() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        SkillEffectHelpers::apply_stat_buff(&mut state, &mut pet, "speed", 0);
        assert!(pet.buffs.is_empty());
    }

    #[test]
    fn test_apply_stat_buff_accumulate() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        let key = BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: None,
            from_trait: false,
        };
        pet.buffs.insert(
            key.clone(),
            BuffEntry {
                stacks: 3,
                polarity: BuffPolarity::Positive,
                parasite_source: None,
                duration: None,
            },
        );
        SkillEffectHelpers::apply_stat_buff(&mut state, &mut pet, "attack", 2);
        assert_eq!(pet.buffs.get(&key).map(|e| e.stacks), Some(5));
    }

    #[test]
    fn test_apply_stat_buff_cancel_out() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        let key = BuffKey::Typed {
            buff_type: BuffType::Attack,
            halved: false,
            source: None,
            from_trait: false,
        };
        pet.buffs.insert(
            key.clone(),
            BuffEntry {
                stacks: 3,
                polarity: BuffPolarity::Positive,
                parasite_source: None,
                duration: None,
            },
        );
        SkillEffectHelpers::apply_stat_buff(&mut state, &mut pet, "attack", -3);
        assert!(pet.buffs.get(&key).is_none());
    }

    #[test]
    fn test_add_status_new() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        SkillEffectHelpers::add_status(&mut state, &mut pet, StatusType::Poison, 3, None);
        assert_eq!(pet.status_effects.len(), 1);
        assert_eq!(pet.status_effects[0].r#type, StatusType::Poison);
        assert_eq!(pet.status_effects[0].stacks, 3);
    }

    #[test]
    fn test_add_status_accumulate() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        pet.status_effects.push(StatusEffect {
            r#type: StatusType::Poison,
            stacks: 2,
            parasited_by: None,
        });
        SkillEffectHelpers::add_status(&mut state, &mut pet, StatusType::Poison, 3, None);
        assert_eq!(pet.status_effects.len(), 1);
        assert_eq!(pet.status_effects[0].stacks, 5);
    }

    #[test]
    fn test_add_status_zero_stacks() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        SkillEffectHelpers::add_status(&mut state, &mut pet, StatusType::Burn, 0, None);
        assert!(pet.status_effects.is_empty());
    }

    #[test]
    fn test_add_status_with_parasited_by() {
        let mut state = make_test_state();
        let mut pet = make_test_pet();
        SkillEffectHelpers::add_status(
            &mut state,
            &mut pet,
            StatusType::Parasite,
            1,
            Some("attacker_1".to_string()),
        );
        assert_eq!(pet.status_effects.len(), 1);
        assert_eq!(
            pet.status_effects[0].parasited_by,
            Some("attacker_1".to_string())
        );
    }

    #[test]
    fn test_effective_cost_default() {
        let pet = make_test_pet();
        let mut skill = BattleSkillSpec::default();
        skill.energy_cost = 5;
        let state = make_test_state();
        assert_eq!(
            SkillEffectHelpers::effective_cost(&pet, &skill, &state, 0),
            5
        );
    }

    #[test]
    fn test_effective_cost_min_zero() {
        let pet = make_test_pet();
        let mut skill = BattleSkillSpec::default();
        skill.energy_cost = -1;
        let state = make_test_state();
        assert_eq!(
            SkillEffectHelpers::effective_cost(&pet, &skill, &state, 0),
            0
        );
    }

    #[test]
    fn test_effective_power_default() {
        let pet = make_test_pet();
        let mut skill = BattleSkillSpec::default();
        skill.power = 100;
        let state = make_test_state();
        assert_eq!(
            SkillEffectHelpers::effective_power(&pet, &skill, &state, 0),
            100
        );
    }

    #[test]
    fn test_effective_power_min_zero() {
        let pet = make_test_pet();
        let mut skill = BattleSkillSpec::default();
        skill.power = -10;
        let state = make_test_state();
        assert_eq!(
            SkillEffectHelpers::effective_power(&pet, &skill, &state, 0),
            0
        );
    }

    #[test]
    fn test_get_sprout_bonus_default() {
        let state = make_test_state();
        let pet = make_test_pet();
        assert_eq!(SkillEffectHelpers::get_sprout_bonus(&state, &pet), 0);
    }
}