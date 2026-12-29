//! 身份锚点（勿以拼音文件名猜特性名）：官方名「银头寸」。
//! 来源：S5 爆料图鉴·地银链家族（地绡银龙），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §2）。
//! 官方文本：「自己每消耗1点能量，回合结束时获得魔攻+10%。」
//!
//! 实现（ADR-202 B1；2026-11-10 用户裁定收敛 DBT-ENGINE-028-⑦）+ 回合初快照能量（`on_turn_start`）
//! + 回合内增量记录（`on_energy_gained`）→ `on_turn_end` 按「初值 + 获得 − 当前」
//! 推算本回合消耗量并落层数；魔攻走 [Trait::get_conditional_stat_bonus] 的
//! `magicAttack` 单独通道（每层 +10%，累积）。
//! **通道与持续口径（用户 2026-11-10 裁定）**：走特性通道；**换人不保留**
//! ⇒ 不覆写 `is_permanent`（默认 false = 换人时 `clear_trait_buffs` 清除
//! `银头寸` / `银头寸_回合初能量` / `银头寸_回合获得`）。
//! 扣除对手通过 EffectContext::lose_energy 造成的实际失能。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

pub struct YinTouCunTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YinTouCunTrait);

impl YinTouCunTrait {
    const LOST: &'static str = "银头寸_被动失能";
    /// 已结算层数 key。
    pub const BUFF_KEY: &'static str = "银头寸";
    /// 回合初能量快照 key。
    pub const TURN_START_KEY: &'static str = "银头寸_回合初能量";
    /// 回合内获得能量累计 key。
    pub const GAINED_KEY: &'static str = "银头寸_回合获得";
    /// 每层魔攻加成（+10%）。
    pub const BONUS_PER_STACK: f64 = 0.10;
    /// 层数上限（防无限对局累积）。
    pub const MAX_STACKS: i32 = 50;
}

impl Trait for YinTouCunTrait {
    crate::balance::bind_handler!();
    // 不覆写 is_permanent（默认 false）：用户 2026-11-10 裁定「换人不保留」
    // ⇒ 换人时 trait_buffs 全清（含已累积魔攻层数与回合内快照/累计键）。

    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        ctx.add_trait_buff(side_idx, Self::TURN_START_KEY, ctx.get_energy(side_idx));
        ctx.add_trait_buff(side_idx, Self::GAINED_KEY, 0);
        if ctx.get_trait_buff_stacks(side_idx, Self::LOST) != 0 {
            ctx.add_trait_buff(side_idx, Self::LOST, 0);
        }
    }

    fn on_forced_energy_loss(&self, ctx: &mut dyn EffectContext, side: usize, amount: i32) {
        let lost = ctx.get_trait_buff_stacks(side, Self::LOST);
        ctx.add_trait_buff(side, Self::LOST, lost + amount);
    }

    fn on_energy_gained(&self, ctx: &mut dyn EffectContext, side_idx: usize, amount: i32) {
        if amount <= 0 {
            return;
        }
        let gained = ctx.get_trait_buff_stacks(side_idx, Self::GAINED_KEY);
        ctx.add_trait_buff(side_idx, Self::GAINED_KEY, gained + amount);
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let start = ctx.get_trait_buff_stacks(side_idx, Self::TURN_START_KEY);
        let gained = ctx.get_trait_buff_stacks(side_idx, Self::GAINED_KEY);
        let now = ctx.get_energy(side_idx);
        let consumed = (start + gained - now - ctx.get_trait_buff_stacks(side_idx, Self::LOST)).max(0);
        if consumed <= 0 {
            return;
        }
        let stacks = (ctx.get_trait_buff_stacks(side_idx, Self::BUFF_KEY) + consumed)
            .min(ctx.battle_rules().param_i32(830, Self::MAX_STACKS));
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, stacks);
        ctx.add_log(format!(
            "  [银头寸] 本回合消耗{consumed}点能量 → 魔攻+{}%（累计+{}%）",
            consumed * ctx.battle_rules().param_i32(533, 10),
            stacks * ctx.battle_rules().param_i32(533, 10)
        ));
    }

    /// 魔攻加成通道（`magicAttack` 仅魔攻）：每层 +10%。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "magicAttack" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0).max(0);
        stacks as f64 * self.bound_rules().param_f64(230, Self::BONUS_PER_STACK)
    }

    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        let stacks = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0);
        if stacks <= 0 {
            return None;
        }
        Some(format!("魔攻+{}%（耗能×{stacks}）", stacks * self.bound_rules().param_i32(533, 10)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["ground".to_string()],
            level: 60,
            trait_name: Some("银头寸".to_string()),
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
                    pets: vec![PetBattleState::new(spec("地绡银龙"), 0, 100, 5, 10)],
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
    fn consumed_energy_becomes_magic_attack() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            // 回合初能量 5；获得 3 → 8；消耗 6 → 2。消耗 = 5 + 3 − 2 = 6。
            YinTouCunTrait.on_turn_start(&mut ctx, 0);
            ctx.gain_energy(0, 3);
            assert_eq!(ctx.get_trait_buff_stacks(0, YinTouCunTrait::GAINED_KEY), 3);
            ctx.lose_energy(0, 6);
            YinTouCunTrait.on_turn_end(&mut ctx, 0);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.trait_buffs.get(YinTouCunTrait::BUFF_KEY), Some(&6));
        let magic = YinTouCunTrait.get_conditional_stat_bonus(pet, "magicAttack");
        assert!((magic - 0.6).abs() < 1e-9, "6层×10% 应为 0.6，实际 {magic}");
        assert_eq!(YinTouCunTrait.get_conditional_stat_bonus(pet, "attack"), 0.0);
        assert_eq!(YinTouCunTrait.get_conditional_stat_bonus(pet, "physicalAttack"), 0.0);
    }

    #[test]
    fn capped_energy_gain_only_counts_actual_gain() {
        let mut state = make_state();
        let mut ctx = EngineContext::new_status(&mut state, 0);
        YinTouCunTrait.on_turn_start(&mut ctx, 0);
        ctx.gain_energy(0, 8); // 5 -> 10, only 5 gained.
        ctx.gain_energy(0, 3); // Full, no second gain.
        assert_eq!(ctx.get_trait_buff_stacks(0, YinTouCunTrait::GAINED_KEY), 5);
        ctx.lose_energy(0, 1);
        YinTouCunTrait.on_turn_end(&mut ctx, 0);
        assert_eq!(ctx.get_trait_buff_stacks(0, YinTouCunTrait::BUFF_KEY), 1);
    }

    #[test]
    fn no_consumption_no_stacks() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YinTouCunTrait.on_turn_start(&mut ctx, 0);
            // 只获得不消耗。
            ctx.gain_energy(0, 2);
            assert_eq!(ctx.get_trait_buff_stacks(0, YinTouCunTrait::GAINED_KEY), 2);
            YinTouCunTrait.on_turn_end(&mut ctx, 0);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.trait_buffs.get(YinTouCunTrait::BUFF_KEY), None, "无消耗不落层");
    }
}
