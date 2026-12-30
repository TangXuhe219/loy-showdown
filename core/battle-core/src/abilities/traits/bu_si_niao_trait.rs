use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::status_effect::StatusType;

/// 不死鸟 — 每场战斗1次，受到致命伤害时保留1血，且敌方获得15层灼烧。
///
/// 按**官方描述文本**实现（dev DB `traits.description`，2026-09-15 口径
/// CORR-BATTLE-003：官方文本为唯一语义真源，Dart 参考端实现不作基准）：
/// - 「保留1血」= 伤害照常结算、HP 钳至 1（走 [`Trait::retains_hp_on_fatal_damage`]
///   查询通道 + 引擎 `retain_hp_this_turn` 钳制），**非** Dart 参考端的免疫式；
/// - 每场战斗1次：存活生效时由引擎回调 [`Trait::on_fatal_damage_immunized`]
///   消耗标记并对攻击方施加 15 层灼烧；HP=1 时再受致命伤钳制不触发（阵亡），
///   不消耗标记。
pub struct BuSiNiaoTrait;

/// trait_buffs 中「每场战斗1次」已消耗标记的 key。
const USED_KEY: &str = "_不死鸟_已用";

/// 对攻击方施加的灼烧层数（官方新版文本：15 层）。
const BURN_STACKS: i32 = 15;

impl Trait for BuSiNiaoTrait {
    fn retains_hp_on_fatal_damage(
        &self,
        state: &BattleState,
        defender_idx: usize,
    ) -> bool {
        let pet = state.sides[defender_idx].current_pet();
        // 每场战斗1次：标记已消耗则不再保留1血
        pet.trait_buffs.get(USED_KEY).copied().unwrap_or(0) == 0
    }

    fn on_fatal_damage_immunized(
        &self,
        ctx: &mut dyn EffectContext,
        defender_idx: usize,
        attacker_idx: usize,
    ) {
        // 标记已使用（每场战斗1次）
        ctx.add_trait_buff(defender_idx, USED_KEY, 1);
        // 敌方获得 15 层灼烧
        ctx.add_status(attacker_idx, StatusType::Burn, ctx.battle_rules().param_i32(475, BURN_STACKS));
        ctx.add_log(format!(
            "  [不死鸟] 保留1血，敌方获得{}层灼烧",
            ctx.battle_rules().param_i32(475, BURN_STACKS)
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;

    /// 构造最小对战状态：双方各 1 只满血 100 精灵。
    fn make_state() -> BattleState {
        let make_spec = |id: &str| BattlePetSpec {
            id: id.to_string(),
            name: format!("精灵{id}"),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: None,
            skills: vec![],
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
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let pet = PetBattleState {
                spec: make_spec(&format!("pet_{side_idx}")),
                instance_id: side_idx as i32,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            };
            sides.push(BattleSide {
                pets: vec![pet],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        BattleState {
            sides,
            turn: 1,
            ..Default::default()
        }
    }

    /// 首次致命伤害：保留1血通道放行 + 副作用写入（标记 + 敌方15层灼烧）。
    #[test]
    fn test_first_fatal_damage_retains_and_burn_applied() {
        let mut state = make_state();
        assert!(BuSiNiaoTrait.retains_hp_on_fatal_damage(&state, 0));

        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            BuSiNiaoTrait.on_fatal_damage_immunized(&mut ctx, 0, 1);
        }

        let defender = state.sides[0].current_pet();
        assert_eq!(
            defender.trait_buffs.get(USED_KEY).copied(),
            Some(1),
            "每场1次标记应写入"
        );
        let attacker = state.sides[1].current_pet();
        let burn = attacker
            .status_effects
            .iter()
            .find(|s| s.r#type == StatusType::Burn)
            .expect("攻击方应获得灼烧");
        assert_eq!(burn.stacks, BURN_STACKS);
    }

    /// 标记已消耗后：不再保留1血。
    #[test]
    fn test_second_fatal_damage_not_retained() {
        let mut state = make_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            BuSiNiaoTrait.on_fatal_damage_immunized(&mut ctx, 0, 1);
        }
        assert!(
            !BuSiNiaoTrait.retains_hp_on_fatal_damage(&state, 0),
            "已用过的不死鸟不应再次保留1血"
        );
    }

    /// 与引擎 retain 机制组合：致命伤害结算后 HP 钳至 1（非免疫式），
    /// 实际扣减 = 原HP - 1。
    #[test]
    fn test_fatal_damage_clamped_to_1_hp() {
        let mut state = make_state();
        state.sides[0].current_pet_mut().retain_hp_this_turn = true;
        let actual = state.sides[0].current_pet_mut().take_damage(999);
        assert_eq!(actual, 99, "实际扣减应为 原HP(100) - 1");
        let defender = state.sides[0].current_pet();
        assert_eq!(defender.current_hp, 1, "保留1血：HP 钳至 1");
        assert!(!defender.fainted, "保留1血不应阵亡");
    }
}
