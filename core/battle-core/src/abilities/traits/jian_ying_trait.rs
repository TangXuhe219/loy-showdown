//! 身份锚点（勿以拼音文件名猜特性名）：官方名「剪影」。
//! 来源：S5 爆料图鉴·小剪影家族（影子剪纸），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §10）。
//! 官方文本：「敌方精灵离场时，自己获得技能威力+20。」
//!
//! 实现（ADR-202 B1；2026-11-10 用户裁定收敛 DBT-ENGINE-028-④）：
//! - **触发时机 = 敌方精灵下场时**（`on_opponent_switch_out`，不是换上场时）；
//! - **可多次叠加**（每次离场 +1 层，无「只保留一份」上限）；
//! - 加成通道 = **技能威力 buff**（[Trait::get_fixed_power_modifier] 固定威力
//!   通道，全技能生效），文案口径「技能威力+20」；
//! - 层数挂在特性持有者侧的当前精灵 trait_buffs，`is_permanent = true` 使累积
//!   随持有者换人保留（官方文本未言明清除，用户 2026-11-10 未裁定清除；
//!   [TODO] 若实机证伪「换人丢累积」则移除 is_permanent）。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

pub struct JianYingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JianYingTrait);

impl JianYingTrait {
    /// traitBuffs 累积层数 key。
    pub const BUFF_KEY: &'static str = "剪影";
    /// 每层固定威力加成。
    pub const POWER_PER_STACK: i32 = 20;
    /// 层数上限（防无限换人对局无界累积）。
    pub const MAX_STACKS: i32 = 50;
}

impl JianYingTrait {
    /// 读取当前累积层数（层数挂在特性持有者侧的当前精灵上）。
    fn stacks_of(state: &BattleState, side_idx: usize) -> i32 {
        state.sides[side_idx]
            .current_pet()
            .trait_buffs
            .get(Self::BUFF_KEY)
            .copied()
            .unwrap_or(0)
            .max(0)
    }
}

impl Trait for JianYingTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_opponent_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        opponent_side_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
        let my_side_idx = ctx.opponent_index(opponent_side_idx);
        let current = ctx.get_trait_buff_stacks(my_side_idx, Self::BUFF_KEY);
        if current >= ctx.battle_rules().param_i32(536, Self::MAX_STACKS) {
            return;
        }
        ctx.add_trait_buff(my_side_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(634, 1));
        ctx.add_log(format!(
            "  [剪影] 敌方精灵离场 → 技能威力+{}（累计+{}）",
            ctx.battle_rules().param_i32(537, Self::POWER_PER_STACK),
            (current + ctx.battle_rules().param_i32(635, 1)) * ctx.battle_rules().param_i32(537, Self::POWER_PER_STACK)
        ));
    }

    /// 固定威力加成通道：每层 +20（全技能）。
    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        JianYingTrait::stacks_of(state, side_idx) * self.bound_rules().param_i32(537, Self::POWER_PER_STACK)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let spec = |name: &str| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["ghost".to_string()],
            level: 60,
            trait_name: Some("剪影".to_string()),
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
                    pets: vec![PetBattleState::new(spec("影子剪纸"), 0, 100, 10, 10)],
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
    fn opponent_switch_out_stacks_power() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            JianYingTrait.on_opponent_switch_out(&mut ctx, 1, 0, 0);
            JianYingTrait.on_opponent_switch_out(&mut ctx, 1, 0, 0);
        }
        assert_eq!(
            JianYingTrait.get_fixed_power_modifier(&state, 0, &BattleSkillSpec::default()),
            40,
            "两次离场累积两层，每层+20"
        );
    }

    #[test]
    fn no_switch_out_no_bonus() {
        let state = make_state();
        assert_eq!(
            JianYingTrait.get_fixed_power_modifier(&state, 0, &BattleSkillSpec::default()),
            0
        );
    }
}
