use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 蒸汽革命 — 己方精灵每使用 1 次火系技能，自己入场时获得全技能威力 +10 和物防 +5%。
///
/// 描述来源：seed.db `traits` 表（烈焰狂战士特性，ADR-042 批次 2；旧债特性补全）。
///
/// 实现口径（ADR-042 D6）：
/// - 火系次数 = `skill_type_use_counts[己方侧]["fire"]`（ADR-042 基建累计值）；
/// - 「入场时获得」= **每次入场时点快照**（同旧玩具：trait_buffs 快照，
///   离场清空、再入场重写）；
/// - 「全技能威力 +10」= `get_fixed_power_modifier` 固定威力通道每层 +10；
/// - 「物防 +5%」= `physicalDefense`（仅物防）通道每层 +0.05。
pub struct ZhengQiGeMingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhengQiGeMingTrait);

impl ZhengQiGeMingTrait {
    /// 每次火系技能提供的固定威力加成。
    const POWER_BONUS_PER_STACK: i32 = 10;
    /// 每次火系技能提供的物防加成（+5% = 0.05）。
    const DEFENSE_BONUS_PER_STACK: f64 = 0.05;
    /// 计数系别：火系。
    const COUNT_ELEMENT: &str = "fire";
    /// 火系次数快照的 trait_buffs 键。
    const STACKS_KEY: &str = "zhengQiGeMingStacks";
}

impl Trait for ZhengQiGeMingTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let fire_count = ctx.get_skill_type_use_count(side_idx, Self::COUNT_ELEMENT);
        ctx.set_trait_buff_by_pet_idx(side_idx, pet_idx, Self::STACKS_KEY, fire_count);
        if fire_count > 0 {
            if let Some(name) = ctx.get_pet_name(side_idx, pet_idx) {
                ctx.add_log(format!(
                    "    [蒸汽革命] {} 入场，按己方 {} 次火系技能获得威力+{}、物防+{}%",
                    name,
                    fire_count,
                    fire_count * ctx.battle_rules().param_i32(836, Self::POWER_BONUS_PER_STACK),
                    fire_count * ctx.battle_rules().param_i32(813, 5)
                ));
            }
        }
    }

    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let stacks = state.sides[side_idx]
            .current_pet()
            .trait_buffs
            .get(Self::STACKS_KEY)
            .copied()
            .unwrap_or(0);
        stacks * self.bound_rules().param_i32(836, Self::POWER_BONUS_PER_STACK)
    }

    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "physicalDefense" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::STACKS_KEY).copied().unwrap_or(0);
        stacks as f64 * self.bound_rules().param_f64(234, Self::DEFENSE_BONUS_PER_STACK)
    }

    fn get_passive_bonus_label(
        &self,
        state: &BattleState,
        side_idx: usize,
        _pet: &PetBattleState,
    ) -> Option<String> {
        let stacks = state.sides[side_idx]
            .current_pet()
            .trait_buffs
            .get(Self::STACKS_KEY)
            .copied()
            .unwrap_or(0);
        if stacks > 0 {
            Some(format!(
                "威力+{}、物防+{}%",
                stacks * self.bound_rules().param_i32(836, Self::POWER_BONUS_PER_STACK),
                stacks * self.bound_rules().param_i32(813, 5)
            ))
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
                    pets: vec![make_pet("烈焰狂战士")],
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
    fn test_power_and_defense_scale_with_fire_count() {
        let mut state = make_state();
        // 己方使用过 3 次火系技能
        state.skill_type_use_counts[0].insert("fire".to_string(), 3);
        let t = ZhengQiGeMingTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        let skill = BattleSkillSpec::default();
        assert_eq!(
            t.get_fixed_power_modifier(&state, 0, &skill),
            30,
            "3 次火系 → 全技能威力 +30"
        );
        let pet = state.sides[0].current_pet().clone();
        let bonus = t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "physicalDefense");
        assert!(
            (bonus - 0.15).abs() < 1e-9,
            "3 次火系 → 物防 +15%（实际 {bonus}）"
        );
    }

    #[test]
    fn test_no_bonus_without_fire() {
        let state = make_state();
        let t = ZhengQiGeMingTrait;
        let skill = BattleSkillSpec::default();
        assert_eq!(t.get_fixed_power_modifier(&state, 0, &skill), 0, "无火系使用 → 无威力加成");
    }

    #[test]
    fn test_other_stat_channels_unaffected() {
        let mut state = make_state();
        state.skill_type_use_counts[0].insert("fire".to_string(), 2);
        let t = ZhengQiGeMingTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "defense"),
            0.0,
            "双防通道不受影响（仅物防）"
        );
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&state, 0, &pet, "attack"),
            0.0,
            "双攻通道不受影响"
        );
    }
}
