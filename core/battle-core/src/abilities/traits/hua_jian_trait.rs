use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;

/// 化茧：受到致命伤害时获得萌化并免疫，每只精灵最多2次。
///
/// 通过 [onBeforeFatalDamage] hook 在 [PetBattleState.takeDamage] 之前
/// 截获致命伤害并执行副作用（施加萌化 + 更新计数器）。
/// 本钩子为查询型：返回 true 表示拦截伤害，引擎负责执行萌化施加和计数器更新。
pub struct HuaJianTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HuaJianTrait);

impl HuaJianTrait {
    /// traitBuffs 中的计数 key。
    pub const BUFF_KEY: &'static str = "化茧";

    /// 每只精灵最多触发次数。
    const MAX_TRIGGERS: i32 = 2;
}

impl Trait for HuaJianTrait {
    crate::balance::bind_handler!();
    fn on_before_fatal_damage(&self, state: &BattleState,
        _attacker_idx: usize,
        defender_idx: usize,
        _incoming_damage: i32,
        _source: DamageSource,
    ) -> bool {
        let pet = &state.sides[defender_idx].current_pet();

        // 检查触发次数是否已用完
        let used = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0);
        if used >= self.bound_rules().param_i32(529, Self::MAX_TRIGGERS) {
            return false;
        }

        // 检查萌化上限（对齐 Dart BattlePetSpec.naturalMoeCap **派生**语义：
        // 退化链长 - 1，无链 = 0 不可退化）。
        // 此前读 spec.natural_moe_cap 字段——快照/协议方言均未承载、convert 显式
        // 清零 ⇒ 恒 0 走 == 0 早退，特性整体永不触发（审计 P0-5）。
        let natural_moe_cap = pet
            .spec
            .devolution_chain
            .as_ref()
            .map(|c| c.len() as i32 - 1)
            .unwrap_or(0);
        if natural_moe_cap <= 0 || pet.moe_stacks >= natural_moe_cap {
            return false;
        }

        // 返回 true 通知引擎拦截本次伤害，引擎负责：
        // 1. 更新 traitBuffs['化茧'] 计数器
        // 2. 施加 1 层萌化（退化）
        // 3. 按比例保持 HP（退化前后 HP 比例不变）
        // 4. 输出日志
        true
    }

    /// 化茧免疫生效后的副作用：计数器 +1、获得 1 层萌化（触发退化）。
    ///
    /// 2026-10-19 实机缺口：本回调此前未覆写，导致「免疫致命伤但不萌化」——
    /// 用户看到的是化蝶反复挨致命伤、始终停在原形态。官方文本
    /// 「受到致命伤害时，获得1层萌化，并免疫此次伤害。（最多触发2次）」。
    fn on_fatal_damage_immunized(
        &self,
        ctx: &mut dyn EffectContext,
        defender_idx: usize,
        _attacker_idx: usize,
    ) {
        let used = ctx.get_trait_buff_stacks(defender_idx, Self::BUFF_KEY);
        ctx.add_trait_buff(defender_idx, Self::BUFF_KEY, used + ctx.battle_rules().param_i32(623, 1));
        ctx.add_moe_stacks(defender_idx, ctx.battle_rules().param_i32(117, 1));
        ctx.add_log(format!("  [化茧] 免疫致命伤害，获得{v0}层萌化（{}/{}）",
            used + ctx.battle_rules().param_i32(623, 1),
            ctx.battle_rules().param_i32(529, Self::MAX_TRIGGERS),
                v0 = ctx.battle_rules().param_i32(117, 1)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, DevolutionStage, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;

    /// 三段退化链（100/80/60 种族值），当前处于末阶「化蝶」。
    fn make_state() -> BattleState {
        let stage = |name: &str, v: i32| DevolutionStage {
            name: Some(name.to_string()),
            trait_name: None,
            hp: v,
            attack: v,
            magic_attack: v,
            defense: v,
            magic_defense: v,
            speed: v,
        };
        let spec = BattlePetSpec {
            id: "huadie".to_string(),
            name: "化蝶".to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: Some("化茧".to_string()),
            stats: PetStatsSpec {
                hp: 60,
                attack: 60,
                magic_attack: 60,
                defense: 60,
                magic_defense: 60,
                speed: 60,
            },
            devolution_chain: Some(vec![
                stage("毛毛", 100),
                stage("爬爬", 80),
                stage("化蝶", 60),
            ]),
            initial_evolution_index: Some(2),
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 0, 100, 10, 10);
        pet.evolution_stage_index = Some(2);
        pet.max_evolution_stage_reached = Some(2);
        let other = PetBattleState::new(
            BattlePetSpec {
                id: "target".to_string(),
                name: "靶子".to_string(),
                types: vec!["normal".to_string()],
                level: 60,
                ..Default::default()
            },
            1,
            100,
            10,
            10,
        );
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![pet],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![other],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    /// 首次致命伤：计数器 1、萌化 1 层、名称/种族值退到前一阶。
    #[test]
    fn first_fatal_hit_moes_once() {
        let mut state = make_state();
        assert!(HuaJianTrait.on_before_fatal_damage(
            &state,
            1,
            0,
            999,
            DamageSource::MainSkill
        ));
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HuaJianTrait.on_fatal_damage_immunized(&mut ctx, 0, 1);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.trait_buffs.get(HuaJianTrait::BUFF_KEY).copied(), Some(1));
        assert_eq!(pet.moe_stacks, 1);
        assert_eq!(pet.spec.name, "爬爬", "应退化到前一阶形态");
        assert_eq!(pet.spec.stats.attack, 80, "六维应切换到退化阶");
    }

    /// 第二次仍可触发；第三次不再免疫（最多 2 次）。
    #[test]
    fn hua_jian_max_two_triggers() {
        let mut state = make_state();
        for i in 0..2 {
            assert!(
                HuaJianTrait.on_before_fatal_damage(&state, 1, 0, 999, DamageSource::MainSkill),
                "第 {} 次应可免疫",
                i + 1
            );
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HuaJianTrait.on_fatal_damage_immunized(&mut ctx, 0, 1);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.moe_stacks, 2);
        assert_eq!(pet.spec.name, "毛毛", "两层萌化后退到链首");
        assert!(
            !HuaJianTrait.on_before_fatal_damage(&state, 1, 0, 999, DamageSource::MainSkill),
            "第三次致命伤不应再免疫"
        );
    }
}
