use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 月相 — 敌方受到中毒效果伤害时，自己回复等量生命；每过量回复 10% 生命，敌方获得 1 层中毒。
///
/// 描述来源：seed.db `traits` 表（满月砣特性，ADR-042 批次 2；旧债特性补全）。
///
/// 实现口径（ADR-042 D6，待实测校正）：
/// - 监听 `on_opponent_status_tick`（引擎仅在**持有者当场**时分发，bench 不监听）；
/// - 「回复等量生命」= 按 tick 伤害回血（引擎 heal 自带满血封顶）；
/// - 「过量回复」= 伤害超出可回复缺口的部分；「10% 生命」按**持有者最大生命**计，
///   层数 = floor(过量 / (10% × max_hp))，向下取整、不保留余数；
/// - 叠加的中毒施加给敌方（`add_status(Poison)`），与毒系常规中毒同通道。
pub struct YueXiangTrait;

impl YueXiangTrait {
    /// 每多少比例的过量回复折 1 层中毒（10% = 0.10）。
    const OVERHEAL_RATIO_PER_STACK: f64 = 0.10;
}

impl Trait for YueXiangTrait {
    fn on_opponent_status_tick(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        opponent_side_idx: usize,
        status_type: StatusType,
        damage: i32,
    ) {
        // 仅中毒 tick 且有实际伤害时触发
        if status_type != StatusType::Poison || damage <= 0 {
            return;
        }
        // 持有者已阵亡不回复
        if ctx.get_current_hp(my_side_idx) <= 0 {
            return;
        }
        let max_hp = ctx.get_max_hp(my_side_idx);
        if max_hp <= 0 {
            return;
        }
        // 过量部分 = 伤害 - 可回复缺口（缺口 = max_hp - current_hp）
        let current_hp = ctx.get_current_hp(my_side_idx);
        let deficit = (max_hp - current_hp).max(0);
        let overfill = (damage - deficit).max(0);
        // 回复等量生命（引擎 heal 满血封顶，实际回复 = min(damage, deficit)）
        ctx.heal(my_side_idx, damage);
        ctx.add_log(format!(
            "    [月相] 敌方中毒 tick 伤害 {}，自己回复生命",
            damage
        ));
        // 每过量回复 10% 生命 → 敌方获得 1 层中毒（向下取整）
        if overfill > 0 {
            let threshold = (max_hp as f64 * ctx.battle_rules().param_f64(233, Self::OVERHEAL_RATIO_PER_STACK)).max(1.0);
            let stacks = (overfill as f64 / threshold).floor() as i32;
            if stacks > 0 {
                ctx.add_status(opponent_side_idx, StatusType::Poison, stacks);
                ctx.add_log(format!(
                    "    [月相] 过量回复 {}，敌方获得 {} 层中毒",
                    overfill, stacks
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state(holder_hp: i32) -> BattleState {
        let make_pet = |name: &str, hp: i32| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: hp,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("满月砣", holder_hp)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", 100)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    fn poison_stacks(state: &BattleState, side: usize) -> i32 {
        state.sides[side]
            .current_pet()
            .status_effects
            .iter()
            .filter(|s| s.r#type == StatusType::Poison)
            .map(|s| s.stacks)
            .sum()
    }

    #[test]
    fn test_heals_equal_to_poison_damage() {
        let mut state = make_state(60);
        let t = YueXiangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_opponent_status_tick(&mut ctx, 0, 1, StatusType::Poison, 25);
        }
        assert_eq!(state.sides[0].current_pet().current_hp, 85, "回复 25 点（60→85）");
        assert_eq!(poison_stacks(&state, 1), 0, "无过量回复 → 敌方不叠中毒");
    }

    #[test]
    fn test_overfill_grants_poison_stacks() {
        let mut state = make_state(95);
        let t = YueXiangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            // 伤害 30，缺口仅 5 → 过量 25 = 25% max_hp → 2 层（floor(2.5)）
            t.on_opponent_status_tick(&mut ctx, 0, 1, StatusType::Poison, 30);
        }
        assert_eq!(state.sides[0].current_pet().current_hp, 100, "回复封顶于缺口 5 点");
        assert_eq!(poison_stacks(&state, 1), 2, "过量 25（=25% max_hp）→ 敌方 2 层中毒");
    }

    #[test]
    fn test_no_trigger_for_non_poison_or_zero_damage() {
        let mut state = make_state(60);
        let t = YueXiangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_opponent_status_tick(&mut ctx, 0, 1, StatusType::Burn, 20);
        }
        assert_eq!(state.sides[0].current_pet().current_hp, 60, "灼烧 tick 不触发");
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_opponent_status_tick(&mut ctx, 0, 1, StatusType::Poison, 0);
        }
        assert_eq!(state.sides[0].current_pet().current_hp, 60, "零伤害不触发");
    }
}
