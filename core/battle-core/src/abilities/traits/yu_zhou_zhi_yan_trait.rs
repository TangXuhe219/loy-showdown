use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::team_mark::MarkType;

/// 宇宙之眼 — 敌方每有 1 层星陨印记，自己获得物防 +10%。
///
/// 描述来源：seed.db `traits` 表（Bwiki 实页核验 2026-09-15，ADR-042 批次 1）。
/// 实现通道：`get_conditional_stat_bonus_with_state` 的 **physicalDefense（仅物防）** 通道
/// ——注意不可用 "defense" 双防通道（会错误地同时加成魔防）。
/// 印记读取：星陨印记为**敌方 side 级** TeamMark（`MarkType::Meteor`），
/// 与奇点/量子涨落等施加侧一致。
pub struct YuZhouZhiYanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YuZhouZhiYanTrait);

impl YuZhouZhiYanTrait {
    /// 每层星陨印记提供的物防加成（+10% = 0.10）。
    const DEFENSE_BONUS_PER_STACK: f64 = 0.10;
}

impl Trait for YuZhouZhiYanTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        side_idx: usize,
        _pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "physicalDefense" {
            return 0.0;
        }
        let enemy_idx = 1 - side_idx;
        let stacks = state.sides[enemy_idx].stacks_of(MarkType::Meteor);
        stacks as f64 * self.bound_rules().param_f64(232, Self::DEFENSE_BONUS_PER_STACK)
    }

    fn get_passive_bonus_label(
        &self,
        state: &BattleState,
        side_idx: usize,
        _pet: &PetBattleState,
    ) -> Option<String> {
        let stacks = state.sides[1 - side_idx].stacks_of(MarkType::Meteor);
        if stacks > 0 {
            Some(format!("物防+{}%", (((stacks as f64) * self.bound_rules().param_f64(232, Self::DEFENSE_BONUS_PER_STACK)) * 100.0).round() as i64))
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_state() -> BattleState {
        let make_pet = |name: &str| PetBattleState {
            spec: crate::models::battle_pet_spec::BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                crate::models::battle_state::BattleSide {
                    pets: vec![make_pet("己方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                crate::models::battle_state::BattleSide {
                    pets: vec![make_pet("敌方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    #[test]
    fn test_physical_defense_scales_with_enemy_meteor_stacks() {
        let mut state = make_state();
        let t = YuZhouZhiYanTrait;
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "physicalDefense"),
            0.0,
            "敌方无星陨印记 → 无加成"
        );
        state.sides[1].add_mark(MarkType::Meteor, 3);
        let bonus = t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "physicalDefense");
        assert!(
            (bonus - 0.3).abs() < 1e-9,
            "敌方 3 层星陨 → 物防 +30%（实际 {bonus}）"
        );
    }

    #[test]
    fn test_other_channels_unaffected() {
        let mut state = make_state();
        state.sides[1].add_mark(MarkType::Meteor, 2);
        let t = YuZhouZhiYanTrait;
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "defense"),
            0.0,
            "双防通道不受影响（仅物防）"
        );
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "magicDefense"),
            0.0,
            "魔防通道不受影响（仅物防）"
        );
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "attack"),
            0.0,
            "攻击通道不受影响"
        );
    }

    #[test]
    fn test_reads_enemy_side_not_own() {
        let mut state = make_state();
        // 自己侧有印记不应触发（印记须在敌方侧）
        state.sides[0].add_mark(MarkType::Meteor, 5);
        let t = YuZhouZhiYanTrait;
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "physicalDefense"),
            0.0,
            "己方侧印记不计入"
        );
    }
}
