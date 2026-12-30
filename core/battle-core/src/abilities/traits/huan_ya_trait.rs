//! 身份锚点（勿以拼音文件名猜特性名）：官方名「换牙」。
//! 来源：S5 爆料图鉴·乐乐鲨家族（阿瓦鲨），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §4）。
//! 官方文本：「驱散1次自己的减益后，获得物攻永久+50%。（最多触发1次）」
//!
//! 实现（ADR-202 B1）：「减益被驱散」事件由
//! [PetBattleState::keep_only_positive_buffs_and_clear_statuses]（洗炼/洗礼类
//! 自我驱散的唯一通道）置位 `trait_buffs["换牙_减益已驱散"]` 标志（有实际减益
//! 被清才置位），本特性在 `on_turn_end` 消费标志并落永久层数——
//! 标志置位方式与「化茧」的引擎回写 `traitBuffs['化茧']` 同型（模型层无钩子
//! 通道，借 trait_buffs 作跨层信标）。物攻走 `physicalAttack` 单独通道。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

pub struct HuanYaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HuanYaTrait);

impl HuanYaTrait {
    /// 已触发标记 key（层数 1 = 已触发）。
    pub const BUFF_KEY: &'static str = "换牙";
    /// 驱散信标 key（由 `keep_only_positive_buffs_and_clear_statuses` 置位，
    /// 字符串与模型层硬编码互为锚点，改动须两处同步）。
    pub const DISPELLED_KEY: &'static str = "换牙_减益已驱散";
    /// 物攻加成（+50%）。
    pub const BONUS: f64 = 0.50;
}

impl Trait for HuanYaTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let limit = ctx.battle_rules().param_i32(912, 1);
        if ctx.get_trait_buff_stacks(side_idx, Self::BUFF_KEY) >= limit {
            return;
        }
        if ctx.get_trait_buff_stacks(side_idx, Self::DISPELLED_KEY) <= 0 {
            return;
        }
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, 1);
        ctx.add_trait_buff(side_idx, Self::DISPELLED_KEY, 0);
        ctx.add_log(format!("  [换牙] 驱散自己的减益并获得物攻加成（最多触发{limit}次）"));
    }

    /// 物攻加成通道（`physicalAttack` 仅物攻）：触发后 +50%。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "physicalAttack" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0);
        if stacks > 0 {
            self.bound_rules().param_f64(155, Self::BONUS) * f64::from(stacks.min(self.bound_rules().param_i32(912, 1)))
        } else {
            0.0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::BattleState;
    use crate::models::buff::{BuffEntry, BuffKey, NegativeBuffType};

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["water".to_string()],
            level: 60,
            trait_name: Some("换牙".to_string()),
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![PetBattleState::new(spec("阿瓦鲨"), 0, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![PetBattleState::new(spec("靶子"), 1, 100, 10, 10)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    #[test]
    fn dispel_grants_one_time_physical_attack() {
        let mut state = make_state();
        // 挂一个减益 → 自我驱散（模型层置信标）。
        {
            let pet = state.sides[0].current_pet_mut();
            pet.buffs.insert(
                BuffKey::Negative {
                    negative_type: NegativeBuffType::AttackDown,
                    per_stack_value: 0,
                    only_attack: false,
                },
                BuffEntry::negative(2),
            );
            pet.keep_only_positive_buffs_and_clear_statuses();
            assert!(pet.trait_buffs.get(HuanYaTrait::DISPELLED_KEY).copied().unwrap_or(0) > 0,
                "有实际减益被清应置信标");
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HuanYaTrait.on_turn_end(&mut ctx, 0);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(
            HuanYaTrait.get_conditional_stat_bonus(pet, "physicalAttack"),
            0.5
        );
        // 二次驱散不再触发（最多触发1次）。
        {
            let pet = state.sides[0].current_pet_mut();
            pet.trait_buffs.insert(HuanYaTrait::DISPELLED_KEY.to_string(), 1);
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HuanYaTrait.on_turn_end(&mut ctx, 0);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.trait_buffs.get(HuanYaTrait::BUFF_KEY), Some(&1), "只触发一次");
    }

    #[test]
    fn no_trigger_without_dispel() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HuanYaTrait.on_turn_end(&mut ctx, 0);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.trait_buffs.get(HuanYaTrait::BUFF_KEY), None);
        assert_eq!(HuanYaTrait.get_conditional_stat_bonus(pet, "physicalAttack"), 0.0);
    }

    #[test]
    fn dispel_without_debuffs_does_not_set_flag() {
        let mut state = make_state();
        {
            let pet = state.sides[0].current_pet_mut();
            // 无减益时驱散：不应置信标（「驱散1次自己的减益」需有减益可驱）。
            pet.keep_only_positive_buffs_and_clear_statuses();
            assert!(pet.trait_buffs.get(HuanYaTrait::DISPELLED_KEY).is_none());
        }
    }
}
