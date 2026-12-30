use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 铭记于月亮 — 获得自己击败的精灵的特性（**叠加并存，同时生效**）；每次攻击后自己失去 5% 生命。
///
/// 描述来源：seed.db `traits` 表（诅咒狼灵/新月狼灵/银月狼王特性，ADR-042 批次 2；旧债特性补全）。
///
/// 实现口径（**CORR-BATTLE-004**，用户 2026-09-16 纠正）：
/// - 窃取为**叠加而非覆盖**：击败后把被击败者的特性名追加到持有者
///   `stolen_trait_names`（与主特性 spec.trait_name 并存，多特性同时生效）；
///   与主特性或既有窃取列表同名时不重复追加；
/// - 引擎侧多特性分发 = `TraitAwareHooks::trait_of` 返回 `CompositeTrait`
///   组合对象（单特性行为不变，聚合口径见 composite_trait.rs 头注）；
/// - 「每次攻击后失去 5% 生命」= 每次攻击技能伤害结算后按持有者 max_hp × 5% 直接扣血
///   （仅攻击技能路径，不含状态/反伤），走 `damage_current_pet`，可被扣至阵亡
///   （引擎后续阵亡检查兜底）；
/// - 窃取时机在自损之前（同一次攻击先窃取、后自损）。
pub struct MingJiYuYueLiangTrait;

impl MingJiYuYueLiangTrait {
    /// 每次攻击后的自损比例（5% max_hp）。
    const SELF_DAMAGE_RATIO: f64 = 0.05;
}

impl Trait for MingJiYuYueLiangTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 1. 击败 → 叠加窃取被击败精灵的特性（不覆盖主特性）
        if defender_defeated {
            if let Some(stolen) = ctx.defeated_trait(defender_idx) {
                if ctx.add_stolen_trait(attacker_idx, stolen.clone()) {
                    if let Some(name) = ctx.get_pet_name(attacker_idx, ctx.get_current_pet_idx(attacker_idx)) {
                        ctx.add_log(format!(
                            "    [铭记于月亮] {} 铭记被击败者的特性「{}」（与原有特性同时生效）",
                            name, stolen
                        ));
                    }
                }
            }
        }
        // 2. 每次攻击后自损 5% 生命
        if !_skill.is_attack() { return; }
        let max_hp = ctx.get_max_hp(attacker_idx);
        if max_hp > 0 {
            let loss = ((max_hp as f64) * ctx.battle_rules().param_f64(160, Self::SELF_DAMAGE_RATIO)).floor() as i32;
            if loss > 0 {
                ctx.damage_current_pet(attacker_idx, loss);
                if let Some(name) = ctx.get_pet_name(attacker_idx, ctx.get_current_pet_idx(attacker_idx)) {
                    ctx.add_log(format!("    [铭记于月亮] {} 攻击后失去 {} 点生命", name, loss));
                }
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

    fn make_pet(name: &str, trait_name: Option<&str>) -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                trait_name: trait_name.map(|s| s.to_string()),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        }
    }

    fn make_state() -> BattleState {
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("诅咒狼灵", Some("铭记于月亮"))],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方", Some("戏耍"))],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    #[test]
    fn test_steal_adds_stacked_trait_without_overwriting() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().fainted = true;
        let t = MingJiYuYueLiangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_after_skill_damage(
                &mut ctx, 0, 1, &BattleSkillSpec { category: "physical".into(), ..Default::default() }, 1.0, 3, true, 100,
            );
        }
        let pet = state.sides[0].current_pet();
        // 主特性保留（覆盖式为错误口径，CORR-BATTLE-004）
        assert_eq!(
            pet.spec.trait_name.as_deref(),
            Some("铭记于月亮"),
            "主特性不被覆盖"
        );
        assert_eq!(
            pet.stolen_trait_names,
            vec!["戏耍".to_string()],
            "被击败者特性追加到叠加列表"
        );
        // 自损仍生效：100 - 5 = 95
        assert_eq!(pet.current_hp, 95);
    }

    #[test]
    fn test_steal_accumulates_multiple_victims() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().fainted = true;
        let t = MingJiYuYueLiangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_after_skill_damage(
                &mut ctx, 0, 1, &BattleSkillSpec { category: "physical".into(), ..Default::default() }, 1.0, 3, true, 100,
            );
        }
        // 换第二个敌方（不同特性）再击败
        state.sides[1].current_pet_mut().spec.trait_name = Some("破空".to_string());
        state.sides[1].current_pet_mut().fainted = true;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_after_skill_damage(
                &mut ctx, 0, 1, &BattleSkillSpec { category: "physical".into(), ..Default::default() }, 1.0, 3, true, 100,
            );
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(
            pet.stolen_trait_names,
            vec!["戏耍".to_string(), "破空".to_string()],
            "多次击败持续叠加"
        );
    }

    #[test]
    fn test_no_steal_without_defeat_but_self_damage() {
        let mut state = make_state();
        let t = MingJiYuYueLiangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_after_skill_damage(
                &mut ctx, 0, 1, &BattleSkillSpec { category: "physical".into(), ..Default::default() }, 1.0, 3, false, 50,
            );
        }
        let pet = state.sides[0].current_pet();
        assert!(pet.stolen_trait_names.is_empty(), "未击败不窃取");
        assert_eq!(pet.current_hp, 95, "攻击后仍自损 5%");
    }

    #[test]
    fn test_duplicate_trait_not_restacked() {
        let mut state = make_state();
        // 敌方特性与持有者主特性同名
        state.sides[1].current_pet_mut().fainted = true;
        state.sides[1].current_pet_mut().spec.trait_name = Some("铭记于月亮".to_string());
        let t = MingJiYuYueLiangTrait;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            t.on_after_skill_damage(
                &mut ctx, 0, 1, &BattleSkillSpec { category: "physical".into(), ..Default::default() }, 1.0, 3, true, 100,
            );
        }
        assert!(
            state.sides[0].current_pet().stolen_trait_names.is_empty(),
            "与主特性同名不重复叠加"
        );
    }
}
