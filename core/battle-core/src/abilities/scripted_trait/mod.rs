//! 脚本特性（对齐 Dart scripted_trait/scripted_trait.dart）。
//!
//! [ScriptedTrait] 实现 [crate::abilities::r#trait::Trait] 的查询型 hook：
//! 对每个 hook 查找对应事件（event）的 trigger，condition 求值通过后按
//! effect 类型计算贡献值，并按聚合策略（累乘/累加/覆盖/或）合并。
//!
//! 接入方式：`DynamicTraitRegistry::load_traits_json(traits_json)` 批量注册，
//! 引擎经 TraitAwareHooks 按 trait_name 解析调用（动态 > 编译期内置）。
//! mutation 型 hook（入场/回合开始等）不属声明式 DSL 范畴，走编译期特性。

pub mod condition;
pub mod context;
pub mod effect;
pub mod schema;

use serde_json::{Value as Json, json};

use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::Trait;
use crate::models::{BattleSkillSpec, BattleState, PetBattleState};

use context::{base_context, with_skill_and_event};
use effect::EffectOutcome;
use schema::{TraitConfig, TriggerConfig};

/// 脚本特性：由 traits.json 声明，运行时分派 trigger。
pub struct ScriptedTrait {
    name: String,
    is_permanent: bool,
    initial_energy: i32,
    energy_cap: i32,
    triggers: Vec<TriggerConfig>,
}

impl ScriptedTrait {
    /// 从声明构建（不校验兼容矩阵——已在 schema 解析期过滤）。
    pub fn from_config(config: TraitConfig) -> Self {
        Self {
            name: config.name,
            is_permanent: config.is_permanent,
            initial_energy: config.initial_energy,
            energy_cap: config.energy_cap,
            triggers: config.triggers,
        }
    }

    /// 条件求值（异常容错为 false，保证战斗不中断）。
    fn condition_passes(&self, condition: &str, ctx: &Json) -> bool {
        condition::evaluate(condition, ctx).unwrap_or(false)
    }

    /// 求值通过且效果类型匹配的 trigger 列表。
    fn matched_triggers<'a>(
        &'a self,
        event: &str,
        effect_types: &[&str],
        ctx: &Json,
    ) -> Vec<&'a TriggerConfig> {
        self.triggers
            .iter()
            .filter(|t| t.event == event && effect_types.contains(&t.effect.r#type.as_str()))
            .filter(|t| self.condition_passes(&t.condition, ctx))
            .collect()
    }
}

/// DamageSource → event.source 字符串（对齐 Dart：mainSkill/counterAttack/...）。
fn source_to_str(s: &DamageSource) -> &'static str {
    match s {
        DamageSource::MainSkill => "mainSkill",
        DamageSource::CounterAttack => "counterAttack",
        DamageSource::StarfallExplosion => "starfallExplosion",
        DamageSource::StatusTick => "statusTick",
    }
}

/// 从 EffectOutcome 取 f64（聚合用）。
fn as_float(outcome: &EffectOutcome) -> f64 {
    match outcome {
        EffectOutcome::Float(v) => *v,
        EffectOutcome::Int(v) => *v as f64,
        EffectOutcome::Bool(_) => 0.0,
    }
}

/// 从 EffectOutcome 取 i32。
fn as_int(outcome: &EffectOutcome) -> i32 {
    match outcome {
        EffectOutcome::Float(v) => *v as i32,
        EffectOutcome::Int(v) => *v,
        EffectOutcome::Bool(_) => 0,
    }
}

impl Trait for ScriptedTrait {
    fn is_permanent(&self) -> bool {
        self.is_permanent
    }

    fn initial_energy(&self) -> i32 {
        self.initial_energy
    }

    fn energy_cap(&self) -> i32 {
        self.energy_cap
    }

    // ── on_incoming_damage → modify_incoming_damage（累乘，默认 1.0） ──
    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        attack_type: &str,
        source: DamageSource,
        effective_cost: i32,
    ) -> f64 {
        let ctx = base_context(state, defender_idx);
        let event = json!({
            "source": source_to_str(&source),
            "attack_type": attack_type,
            "effective_cost": effective_cost,
            "incoming_damage": 0,
        });
        let ctx = with_skill_and_event(ctx, None, Some(event));
        let mut acc = 1.0;
        for t in self.matched_triggers("on_incoming_damage", &["modify_incoming_damage"], &ctx) {
            if let Ok(outcome) = effect::execute(&t.effect) {
                acc *= as_float(&outcome);
            }
        }
        acc
    }

    // ── on_skill_power → 三个效果（累加，默认 0） ──
    fn get_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        let ctx = with_skill_and_event(base_context(state, side_idx), Some(skill), Some(json!({})));
        self.accumulate_f64("on_skill_power", &["modify_skill_power_multiplier"], &ctx)
    }

    fn get_power_percent_delta(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        let ctx = with_skill_and_event(base_context(state, side_idx), Some(skill), Some(json!({})));
        self.accumulate_f64("on_skill_power", &["modify_skill_power_percent"], &ctx)
    }

    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let ctx = with_skill_and_event(base_context(state, side_idx), Some(skill), Some(json!({})));
        let mut acc = 0i32;
        for t in self.matched_triggers("on_skill_power", &["modify_skill_power_fixed"], &ctx) {
            if let Ok(outcome) = effect::execute(&t.effect) {
                acc += as_int(&outcome);
            }
        }
        acc
    }

    // ── on_stat_query → provide_stat_bonus（stat 匹配才累加，默认 0.0） ──
    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        side_idx: usize,
        _pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        let ctx = base_context(state, side_idx);
        let mut acc = 0.0;
        for t in self.matched_triggers("on_stat_query", &["provide_stat_bonus"], &ctx) {
            let matched = t
                .effect
                .params
                .get("stat")
                .and_then(|v| v.as_str())
                .map(|s| s == stat)
                .unwrap_or(false);
            if matched {
                if let Ok(outcome) = effect::execute(&t.effect) {
                    acc += as_float(&outcome);
                }
            }
        }
        acc
    }

    // ── on_type_modifier → override_type_modifier（首个匹配，默认 None） ──
    fn get_type_modifier_override(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        original_modifier: f64,
    ) -> Option<f64> {
        let ctx = with_skill_and_event(
            base_context(state, attacker_idx),
            None,
            Some(json!({ "original_modifier": original_modifier })),
        );
        for t in self.matched_triggers("on_type_modifier", &["override_type_modifier"], &ctx) {
            if let Ok(outcome) = effect::execute(&t.effect) {
                return Some(as_float(&outcome));
            }
        }
        None
    }

    // ── on_priority → modify_priority（累加，默认 0） ──
    fn get_priority_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill_index: Option<i32>,
    ) -> i32 {
        let ctx = base_context(state, side_idx);
        let mut acc = 0i32;
        for t in self.matched_triggers("on_priority", &["modify_priority"], &ctx) {
            if let Ok(outcome) = effect::execute(&t.effect) {
                acc += as_int(&outcome);
            }
        }
        acc
    }

    // ── on_hit_count → modify_hit_count（累加 base）/ override_hit_count（覆盖） ──
    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let base = skill.max_hits.unwrap_or(1).max(1);
        let ctx = with_skill_and_event(base_context(state, side_idx), Some(skill), Some(json!({})));
        let mut acc = base;
        for t in self.matched_triggers("on_hit_count", &["modify_hit_count"], &ctx) {
            if let Ok(outcome) = effect::execute(&t.effect) {
                acc += as_int(&outcome);
            }
        }
        acc
    }

    fn get_hit_count_override(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<i32> {
        let ctx = with_skill_and_event(base_context(state, side_idx), Some(skill), Some(json!({})));
        for t in self.matched_triggers("on_hit_count", &["override_hit_count"], &ctx) {
            if let Ok(outcome) = effect::execute(&t.effect) {
                return Some(as_int(&outcome));
            }
        }
        None
    }

    // ── on_self_energy_cost → modify_energy_cost_multiplier（累乘，默认 1.0） ──
    fn get_energy_cost_change_multiplier(&self, state: &BattleState, side_idx: usize) -> f64 {
        let ctx = base_context(state, side_idx);
        self.accumulate_f64("on_self_energy_cost", &["modify_energy_cost_multiplier"], &ctx)
    }

    // ── on_charging_query → allow_charging_any_skill（或短路，默认 false） ──
    fn can_use_any_skill_while_charging(&self, state: &BattleState, side_idx: usize) -> bool {
        let ctx = base_context(state, side_idx);
        !self
            .matched_triggers("on_charging_query", &["allow_charging_any_skill"], &ctx)
            .is_empty()
    }

    // ── on_fatal_damage → immune_fatal_damage（或短路，默认 false） ──
    fn on_before_fatal_damage(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        defender_idx: usize,
        incoming_damage: i32,
        source: DamageSource,
    ) -> bool {
        let ctx = base_context(state, defender_idx);
        let event = json!({
            "source": source_to_str(&source),
            "incoming_damage": incoming_damage,
        });
        let ctx = with_skill_and_event(ctx, None, Some(event));
        !self
            .matched_triggers("on_fatal_damage", &["immune_fatal_damage"], &ctx)
            .is_empty()
    }
}

impl ScriptedTrait {
    /// 累加型 f64 聚合（默认 0.0）。
    fn accumulate_f64(&self, event: &str, effect_types: &[&str], ctx: &Json) -> f64 {
        let mut acc = 0.0;
        for t in self.matched_triggers(event, effect_types, ctx) {
            if let Ok(outcome) = effect::execute(&t.effect) {
                acc += as_float(&outcome);
            }
        }
        acc
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{BattlePetSpec, BattleSide, PetBattleState};

    fn make_side(hp: i32) -> BattleSide {
        BattleSide {
            pets: vec![PetBattleState {
                spec: BattlePetSpec {
                    name: "乌拉塔".into(),
                    trait_name: Some("硬甲".into()),
                    types: vec!["grass".into()],
                    ..Default::default()
                },
                current_hp: hp,
                max_hp: 200,
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    fn make_state(hp: i32) -> BattleState {
        BattleState {
            sides: vec![make_side(hp), make_side(200)],
            turn: 1,
            ..Default::default()
        }
    }

    fn trait_from(json: serde_json::Value) -> ScriptedTrait {
        let cfg: TraitConfig = serde_json::from_value(json).unwrap();
        ScriptedTrait::from_config(cfg)
    }

    #[test]
    fn unconditional_damage_reduction() {
        // 硬甲：无条件减伤 50%。
        let t = trait_from(serde_json::json!({
            "name": "硬甲",
            "triggers": [{"event": "on_incoming_damage",
                          "effect": {"type": "modify_incoming_damage", "params": {"modifier": 0.5}}}]
        }));
        let state = make_state(100);
        assert_eq!(
            t.get_incoming_damage_modifier(&state, 0, "grass", DamageSource::MainSkill, 5),
            0.5
        );
        // 非来源无关：始终生效。
        assert_eq!(
            t.get_incoming_damage_modifier(&state, 0, "grass", DamageSource::CounterAttack, 5),
            0.5
        );
    }

    #[test]
    fn conditioned_damage_reduction() {
        // 低血减伤：self.hp <= 100 时 0.7；否则 1.0。
        let t = trait_from(serde_json::json!({
            "name": "低血减伤",
            "triggers": [{"event": "on_incoming_damage",
                          "condition": "self.hp <= 100",
                          "effect": {"type": "modify_incoming_damage", "params": {"modifier": 0.7}}}]
        }));
        // hp=50 → 生效 0.7。
        assert_eq!(
            t.get_incoming_damage_modifier(&make_state(50), 0, "grass", DamageSource::MainSkill, 5),
            0.7
        );
        // hp=150 → 不生效 1.0。
        assert_eq!(
            t.get_incoming_damage_modifier(&make_state(150), 0, "grass", DamageSource::MainSkill, 5),
            1.0
        );
    }

    #[test]
    fn power_delta_and_hit_count() {
        // 顺风：技能威力乘区 +0.5。
        let t = trait_from(serde_json::json!({
            "name": "顺风",
            "triggers": [{"event": "on_skill_power",
                          "effect": {"type": "modify_skill_power_multiplier", "params": {"delta": 0.5}}}]
        }));
        let state = make_state(100);
        let mut skill = BattleSkillSpec::default();
        skill.max_hits = Some(3);
        assert_eq!(t.get_power_modifier(&state, 0, &skill), 0.5);
        // 连击数不叠加（无 hit_count 效果）。
        assert_eq!(t.get_hit_count(&state, 0, &skill), 3);
    }

    #[test]
    fn stat_bonus_matches_stat() {
        let t = trait_from(serde_json::json!({
            "name": "铁壁",
            "triggers": [{"event": "on_stat_query",
                          "effect": {"type": "provide_stat_bonus", "params": {"stat": "defense", "bonus": 0.8}}}]
        }));
        let state = make_state(100);
        let pet = &state.sides[0].pets[0];
        assert_eq!(t.get_conditional_stat_bonus_with_state(&state, 0, pet, "defense"), 0.8);
        assert_eq!(t.get_conditional_stat_bonus_with_state(&state, 0, pet, "attack"), 0.0);
    }

    #[test]
    fn permanent_and_energy() {
        let t = trait_from(serde_json::json!({
            "name": "X", "is_permanent": true, "initial_energy": 5, "energy_cap": 15, "triggers": []
        }));
        assert!(t.is_permanent());
        assert_eq!(t.initial_energy(), 5);
        assert_eq!(t.energy_cap(), 15);
    }
}
