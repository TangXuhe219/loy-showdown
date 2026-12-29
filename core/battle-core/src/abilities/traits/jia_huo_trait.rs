use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 嫁祸 — 每失去 25% 生命，连击数 +2。
///
/// 独立于增益状态连击数，纯 HP 比例动态判定。
/// 基础连击数取自技能自身（`skill.max_hits`，与默认特性钩子同口径），
/// 本特性在此基础上按丢失 HP 区间累加；**仅连击技能**享受加成。
pub struct JiaHuoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JiaHuoTrait);

impl JiaHuoTrait {
    /// 每完整丢失一个 25% HP 区间所增加的连击数。
    const EXTRA_HITS_PER_INTERVAL: i32 = 2;
}

impl Trait for JiaHuoTrait {
    crate::balance::bind_handler!();
    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 技能基础连击数 = 技能自身段数（Dart 参考端 `super.getHitCount` 同口径）。
        // ADR-434 PF-009（2026-12-01 disproved）：此前这里取 `pet.spec.skills.len()`
        // ——技能栏长度（恒 4）当基础段数，迁移期占位没换掉，与本类文档「基础连击数
        // 取自技能自身」自相矛盾；协议 s076 T16 朔夜伊芙（HP 已损 13.5%，0 区间）施放
        // 2 连击的黑手被算成 4 段。
        let base_hit_count = skill.max_hits.unwrap_or(1).max(1);

        // 连击数加成仅对连击技能生效：协议 s012 T14 非连击技「诋毁」在 +6 加成展示
        // （21080150 stacks=6）下仍 1 段；与引擎 `hitCount` trait_buff 的 is_combo
        // 门槛同口径（`derive_hit_count`）。Dart 参考端没有这道门，以协议为准。
        if !skill.is_combo {
            return base_hit_count;
        }

        let pet = state.sides[side_idx].current_pet();
        let max_hp = pet.max_hp;
        let current_hp = pet.current_hp;

        // 防御：maxHp 不应为 0
        if max_hp <= 0 {
            return base_hit_count;
        }

        // 纯整数运算：lostHp * 4 / maxHp → floor → 完整 25% 区间数
        let lost_hp = max_hp - current_hp;
        let num_intervals = (lost_hp * self.bound_rules().param_i32(140, 4)) / max_hp;

        if num_intervals <= 0 {
            return base_hit_count;
        }

        base_hit_count + num_intervals * self.bound_rules().param_i32(535, Self::EXTRA_HITS_PER_INTERVAL)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::r#trait::Trait;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn skill(max_hits: Option<i32>, is_combo: bool) -> BattleSkillSpec {
        BattleSkillSpec { max_hits, is_combo, ..Default::default() }
    }

    /// 一只嫁祸持有者（maxHp 由调用方给；与 qin_shi_trait 测试同一套最小状态）。
    fn state_with_hp(max_hp: i32, current_hp: i32) -> BattleState {
        let pet = PetBattleState {
            spec: BattlePetSpec { id: "朔夜伊芙".to_string(), name: "朔夜伊芙".to_string(), ..Default::default() },
            instance_id: 1,
            max_hp,
            current_hp,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide { pets: vec![pet], current_idx: 0, lives: 4, ..Default::default() },
                BattleSide { pets: vec![PetBattleState::default()], current_idx: 0, lives: 4, ..Default::default() },
            ],
            ..Default::default()
        }
    }

    /// 协议 s076 T16：HP 338/391（已损 13.5%，0 区间），2 连击的黑手 = 2 段。
    #[test]
    fn base_is_skill_max_hits_not_skill_bar_length() {
        let state = state_with_hp(391, 338);
        assert_eq!(JiaHuoTrait.get_hit_count(&state, 0, &skill(Some(2), true)), 2);
    }

    /// 协议 s076 T20：HP 292/391（已损 25.3%，1 区间），1 连击的音波弹 = 3 段。
    #[test]
    fn one_lost_interval_adds_two_hits() {
        let state = state_with_hp(391, 292);
        assert_eq!(JiaHuoTrait.get_hit_count(&state, 0, &skill(Some(1), true)), 3);
    }

    /// 协议 s012 T14：已损约 80%（3 区间）时施放非连击技「诋毁」仍 1 段；
    /// 同样 HP 下连击技才吃到 +6。
    #[test]
    fn non_combo_skill_gets_no_bonus() {
        let state = state_with_hp(391, 80);
        assert_eq!(JiaHuoTrait.get_hit_count(&state, 0, &skill(None, false)), 1);
        assert_eq!(JiaHuoTrait.get_hit_count(&state, 0, &skill(None, true)), 7);
    }

    /// 边界（Dart 参考端用户确认口径）：刚好 25% 触发第一段，差 1 点不触发。
    #[test]
    fn interval_boundary_is_floor() {
        // maxHp 100：剩 76 ⇒ 已损 24 ⇒ 0 区间；剩 75 ⇒ 已损 25 ⇒ 1 区间。
        let state = state_with_hp(100, 76);
        assert_eq!(JiaHuoTrait.get_hit_count(&state, 0, &skill(Some(1), true)), 1);
        let state = state_with_hp(100, 75);
        assert_eq!(JiaHuoTrait.get_hit_count(&state, 0, &skill(Some(1), true)), 3);
    }
}
