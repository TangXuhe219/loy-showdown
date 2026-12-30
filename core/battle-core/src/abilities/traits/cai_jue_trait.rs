use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 裁决 — 圣光迪莫：首领化成功时首个技能替换为光系愿力冲击（整场持续）；每次造成克制伤害叠加攻防速+20%（上限 99 层），回复2能量。
///
/// 注：SKILL_CONF 描述把「首个技能替换」写在克制伤害之后，属描述滞后；实机口径为首领化时替换。
pub struct CaiJueTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub CaiJueTrait);

/// 迪莫家族（裁决/滋养/点燃/净化）共用的愿力冲击替换落地（ADR-108 P0-4）。
///
/// 首领化成功时替换首个技能，替换整场持续。
/// 复用 DBT-ENGINE-016 身份键整场替换通道（`permanent_skill_name_replacements`，
/// 按技能名替换、传动不漂移）；愿力冲击 spec 由单一构造原语生成（威力 80/能耗 2/
/// counterStatus/双攻更高方定伤害类型，属性 = 特性对应系）。
pub(crate) fn apply_willpower_replacement(
    ctx: &mut dyn EffectContext,
    attacker_idx: usize,
    element: &str,
    trait_name: &str,
) {
    // 首技能 = runtime 槽 0（携带技能首位）
    let Some(first_skill) = ctx.get_skill_name_at(attacker_idx, 0) else {
        return;
    };
    let attack = ctx.get_pet_stat(attacker_idx, "attack").unwrap_or(0);
    let magic_attack = ctx.get_pet_stat(attacker_idx, "magic_attack").unwrap_or(0);
    let spec = BattleSkillSpec::willpower_strike(
        format!("willpower_strike_{element}"),
        element,
        attack,
        magic_attack,
    );
    if ctx.replace_skill_with_spec(attacker_idx, &first_skill, spec) {
        ctx.add_log(format!(
            "  〔{trait_name}〕首个技能「{first_skill}」替换为{element}系愿力冲击（整场）"
        ));
    }
}

impl Trait for CaiJueTrait {
    crate::balance::bind_handler!();
    fn on_leader_transform(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        super::cai_jue_trait::apply_willpower_replacement(ctx, side_idx, "light", "裁决");
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if type_modifier <= 1.0 { return; }
        let current = ctx.get_trait_buff_stacks(attacker_idx, "裁决");
        if current > 0 {
            let limit = super::zui_hao_de_huo_ban_trait::ZuiHaoDeHuoBanTrait::MAX_STACKS;
            ctx.add_trait_buff(attacker_idx, "裁决", (current + ctx.battle_rules().param_i32(576, 1)).min(limit));
            ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(17, 2));
            return;
        }
        ctx.add_trait_buff(attacker_idx, "裁决", 1);
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(17, 2));
    }

    fn get_conditional_stat_bonus_with_state(&self, state: &BattleState, side_idx: usize, _pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" && stat != "defense" && stat != "speed" { return 0.0; }
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("裁决").copied().unwrap_or(0);
        if stacks <= 0 { return 0.0; }
        stacks as f64 * self.bound_rules().param_f64(12, 0.20)
    }

    fn get_passive_bonus_label(&self, state: &BattleState, side_idx: usize, _pet: &PetBattleState) -> Option<String> {
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("裁决").copied().unwrap_or(0);
        if stacks <= 0 { return None; }
        Some(format!("攻防速+{}%", stacks * 20))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::trait_aware_hooks::TraitAwareHooks;
    use crate::abilities::trait_registry::TraitRegistry;
    use crate::engine::effect_context::EngineContext;
    use crate::engine::BattleEngine;
    use crate::models::battle_action::BattleAction;
    use crate::models::battle_pet_spec::{BattlePetSpec, LeaderFormInfo, PetStatsSpec};
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::battle_state::BattleState;
    use crate::models::pet_battle_state::PetBattleState;

    /// 迪莫四个首领分支的技能属性与克制回调。
    /// 首个技能整场替换为对应系愿力冲击（威力 80/能耗 2/counterStatus/双攻取高）。
    #[test]
    fn dimo_family_replaces_first_skill_with_elemental_willpower_strike() {
        for (trait_name, element) in [("裁决", "light"), ("滋养", "grass"), ("点燃", "fire"), ("净化", "water")] {
            let first_skill = BattleSkillSpec {
                id: "s0".to_string(),
                name: "撞击".to_string(),
                power: 40,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                energy_cost: 2,
                ..Default::default()
            };
            let spec = BattlePetSpec {
                id: "dimo".to_string(),
                name: format!("{trait_name}迪莫"),
                types: vec!["light".to_string()],
                trait_name: Some(trait_name.to_string()),
                skills: vec![first_skill.clone()],
                stats: PetStatsSpec {
                    hp: 100,
                    attack: 120,
                    magic_attack: 80,
                    defense: 100,
                    magic_defense: 100,
                    speed: 100,
                },
                ..Default::default()
            };
            let pet = PetBattleState {
                spec,
                instance_id: 0,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            };
            let mut state = BattleState {
                sides: vec![
                    BattleSide { pets: vec![pet], current_idx: 0, lives: 4, ..Default::default() },
                    BattleSide::default(),
                ],
                turn: 1,
                ..Default::default()
            };

            let registry = TraitRegistry::default_registry();
            let tr = registry.resolve(trait_name).expect("迪莫特性应已注册");
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            tr.on_leader_transform(&mut ctx, 0);
            // 克制伤害（type_modifier > 1）触发属性加成。
            tr.on_after_skill_damage(&mut ctx, 0, 1, &first_skill, 2.0, 2, false, 30);

            let pet = state.sides[0].current_pet();
            let replaced = pet
                .permanent_skill_name_replacements
                .get("撞击")
                .unwrap_or_else(|| panic!("{trait_name} 应写入首技能整场替换"));
            assert_eq!(replaced.name, "愿力冲击");
            assert_eq!(replaced.r#type, element, "{trait_name} 属性应为 {element} 系");
            assert_eq!(replaced.power, 80, "威力 80（用户终裁）");
            assert_eq!(replaced.energy_cost, 2, "能耗 2（用户终裁）");
            assert_eq!(replaced.counter_type, "counterStatus");
            assert_eq!(
                replaced.category, "physical",
                "双攻取高（attack 120 > magic_attack 80）"
            );
            // runtime 消费口径：runtime_skills() 首位 = 愿力冲击（身份键替换生效）
            assert_eq!(pet.runtime_skills()[0].name, "愿力冲击");
            assert_eq!(
                pet.trait_buffs.get(trait_name).copied().unwrap_or(0),
                1,
                "每场 1 次闸 buff 应记录"
            );

            // 再次克制伤害只保留一条技能替换记录。
            let mut ctx2 = EngineContext::new(&mut state, 0, 1);
            tr.on_after_skill_damage(&mut ctx2, 0, 1, &first_skill, 2.0, 2, false, 30);
            assert_eq!(state.sides[0].current_pet().permanent_skill_name_replacements.len(), 1);

            // 非克制伤害（type_modifier <= 1）不触发
            let mut state_nc = {
                // 重建同构状态
                let mut s = state.clone();
                s.sides[0].current_pet_mut().trait_buffs.clear();
                s.sides[0].current_pet_mut().permanent_skill_name_replacements.clear();
                s
            };
            let mut ctx3 = EngineContext::new(&mut state_nc, 0, 1);
            tr.on_after_skill_damage(&mut ctx3, 0, 1, &first_skill, 1.0, 2, false, 20);
            assert!(
                state_nc.sides[0]
                    .current_pet()
                    .permanent_skill_name_replacements
                    .is_empty(),
                "非克制伤害不应触发替换"
            );
        }
    }

    #[test]
    fn dimo_leader_transform_grants_permanent_willpower_before_damage() {
        use crate::test_helpers::test_helpers::create_test_battle_state;
        for (trait_name, element) in [
            ("裁决", "light"),
            ("滋养", "grass"),
            ("点燃", "fire"),
            ("净化", "water"),
        ] {
            let mut spec = create_test_battle_state().sides[0].current_pet().spec.clone();
            spec.skills[0].name = "撞击".into();
            spec.has_leader_form = true;
            spec.leader_trait_name = Some(trait_name.into());
            spec.trait_name = Some("最好的伙伴".into());
            let mut state = create_test_battle_state();
            state.sides[0].current_pet_mut().spec = spec;

            let engine = BattleEngine::new(
                Some(Box::new(TraitAwareHooks::new(
                    TraitRegistry::default_registry(),
                ))),
                None,
                |_, _| 1.0,
            );
            assert_eq!(
                state.sides[0].current_pet().runtime_skills()[0].name,
                "撞击"
            );
            let mut branch_state = state.clone();
            let branch = branch_state.sides[0].current_pet_mut();
            branch.spec.has_branch_evolution = true;
            branch.spec.leader_forms = Some(vec!["未选择".into(), trait_name.into()]);
            branch.spec.leader_form_infos = vec![
                LeaderFormInfo::default(),
                LeaderFormInfo {
                    name: format!("{trait_name}迪莫"),
                    trait_name: Some(trait_name.to_string()),
                    types: vec![element.to_string()],
                    base_stats: None,
                },
            ];
            branch_state.sides[0].team_spec.resonance_magic = Some("进化之力".into());
            branch_state.sides[0].resonance_uses_left = 1;
            engine.execute_turn(
                &mut branch_state,
                BattleAction::ResonanceOnly,
                BattleAction::Wait,
            );
            assert_eq!(
                branch_state.sides[0].current_pet().runtime_skills()[0].name,
                "撞击"
            );
            branch_state
                .pending_evolution_direction
                .as_mut()
                .unwrap()
                .choice = Some(1);
            engine.execute_turn(
                &mut branch_state,
                BattleAction::ResonanceOnly,
                BattleAction::Wait,
            );
            assert_eq!(
                branch_state.sides[0].current_pet().runtime_skills()[0].r#type,
                element
            );
            assert_eq!(
                branch_state.sides[0].current_pet().runtime_skills()[0].name,
                "愿力冲击"
            );

            assert!(!engine.activate_evolution_power(&mut state, 0));
            let pet = state.sides[0].current_pet();

            assert_eq!(pet.runtime_skills()[0].name, "愿力冲击");
            assert_eq!(pet.runtime_skills()[0].r#type, element);
            assert!(pet.trait_buffs.is_empty());
            let pet = state.sides[0].current_pet_mut();
            pet.clear_trait_buffs(&|_| false, false);
            assert_eq!(pet.runtime_skills()[0].r#type, element);
            assert_eq!(pet.runtime_skills()[0].name, "愿力冲击");
        }
    }
}
