use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 旧玩具 — 己方精灵每使用过 1 个不同系别的技能，自己入场时获得双攻 +10%。
///
/// 描述来源：seed.db `traits` 表（Bwiki 实页核验 2026-09-15，ADR-042 批次 2）。
///
/// 实现口径（ADR-042 D6）：
/// - 「使用过 1 个不同系别」= `skill_type_use_counts[己方侧]` 的键数
///   （ADR-042 基建累计值，全类别）；
/// - 「入场时获得」= **每次入场时点快照**：`on_switch_in` 把当时不同系别数
///   写入 per-pet trait_buffs，离场随换人清空、再入场按当时计数重写——
///   在场期间数值恒定为入场时点值，忠实于「入场时获得」语义；
/// - 「双攻」= `attack`（双攻通道），每层 +10%。
pub struct JiuWanJuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JiuWanJuTrait);

impl JiuWanJuTrait {
    /// 每个不同系别提供的双攻加成（+10% = 0.10）。
    const ATTACK_BONUS_PER_TYPE: f64 = 0.10;
    /// 每侧不同系别计数快照的 trait_buffs 键。
    const STACKS_KEY: &str = "jiuWanJuStacks";
}

impl Trait for JiuWanJuTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let distinct = ctx.get_distinct_skill_type_count(side_idx);
        ctx.set_trait_buff_by_pet_idx(side_idx, pet_idx, Self::STACKS_KEY, distinct);
        if distinct > 0 {
            if let Some(name) = ctx.get_pet_name(side_idx, pet_idx) {
                ctx.add_log(format!(
                    "    [旧玩具] {} 入场，按己方 {} 个不同系别获得双攻+{}%",
                    name,
                    distinct,
                    (((distinct as f64) * self.bound_rules().param_f64(156, Self::ATTACK_BONUS_PER_TYPE)) * 100.0).round() as i64
                ));
            }
        }
    }

    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "attack" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::STACKS_KEY).copied().unwrap_or(0);
        stacks as f64 * self.bound_rules().param_f64(156, Self::ATTACK_BONUS_PER_TYPE)
    }

    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        let stacks = pet.trait_buffs.get(Self::STACKS_KEY).copied().unwrap_or(0);
        if stacks > 0 {
            Some(format!("双攻+{}%", (((stacks as f64) * self.bound_rules().param_f64(156, Self::ATTACK_BONUS_PER_TYPE)) * 100.0).round() as i64))
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let make_pet = |name: &str| PetBattleState {
            spec: BattlePetSpec {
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
                BattleSide {
                    pets: vec![make_pet("布灵"), make_pet("布灵布灵")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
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
    fn test_bonus_scales_with_distinct_types() {
        let mut state = make_state();
        // 己方使用过 3 个不同系别
        for t in ["fire", "water", "grass"] {
            state.skill_type_use_counts[0].insert(t.to_string(), 1);
        }
        let t = JiuWanJuTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        let pet = state.sides[0].current_pet().clone();
        let bonus = t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "attack");
        assert!(
            (bonus - 0.3).abs() < 1e-9,
            "3 个不同系别 → 双攻 +30%（实际 {bonus}）"
        );
    }

    #[test]
    fn test_other_channels_unaffected() {
        let mut state = make_state();
        state.skill_type_use_counts[0].insert("fire".to_string(), 2);
        let t = JiuWanJuTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "physicalDefense"),
            0.0,
            "物防通道不受影响（仅双攻）"
        );
    }

    #[test]
    fn test_snapshot_fixed_at_entry_not_live() {
        let mut state = make_state();
        state.skill_type_use_counts[0].insert("fire".to_string(), 1);
        let t = JiuWanJuTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        // 入场后己方又用了新系别：在场期间加成保持入场时点值（快照语义）
        state.skill_type_use_counts[0].insert("water".to_string(), 1);
        let pet = state.sides[0].current_pet().clone();
        let bonus = t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "attack");
        assert!(
            (bonus - 0.1).abs() < 1e-9,
            "入场时点快照 = 1 系别 → 双攻 +10%（实际 {bonus}）"
        );
    }
}
