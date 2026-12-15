//! 人类行为克隆臂 v1（ADR-486 Batch B · 仅内部评测）。
//!
//! ## 当前实际实现效果（频率型行为先验，不是神经 BC）
//! - 读取 `human_clone_prior/v1` 聚合产物（`tools/ml/build_human_clone_prior.py` 从
//!   ADR-479 双视角语料生成；只含物种名 / 技能名 / 槽位计数，无 uin / 昵称原文）。
//! - 决策：始终从引擎 `LegalActionGenerator` 的合法动作集中选一个：
//!   1. 强制补位（合法集全为 `SwitchPet`）：按 `forced_slot_counts[pet_index]` 加权采样；
//!   2. 行动选择：当前出战物种（`spec.name`）的 `skill_counts` / `switch_count` 作为
//!      技能类 vs 换人类先验；技能动作按 `skill_counts[技能名]` 加权、换人动作按
//!      `switch_slot_counts[pet_index]` 加权；物种缺条目时回退全局计数；未命中技能
//!      用拉普拉斯平滑（+0.1）保留小概率；`ResonanceOnly` / `Wait` 仅给极小权重。
//! - 随机流：按 `seed + turn + call_counter` 派生（与 `HabitualAgent` 同款确定性口径），
//!   同 seed 重放逐值一致；`seed=None` 才走熵源（评测路径始终设 seed）。
//! - 显式降级：物种级（不区分形态）、频率模型（离线 held-out 指标见产物
//!   `held_out_eval`）、语料未覆盖技能/物种走全局回退；不使用任何隐藏真值。
//!
//! 合规：✅ L1-001 / L1-003 / L1-016 / L1-018 / L1-019 / L1-020。

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Arc;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

use battle_ai::rng::SimpleRng;
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

/// 产物 schema 版本。
pub const SCHEMA: &str = "human_clone_prior/v1";

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct HumanClonePriorFile {
    pub schema: String,
    #[serde(default)]
    pub generator_version: String,
    #[serde(default)]
    pub source: serde_json::Value,
    pub model: HumanCloneModelFile,
    #[serde(default)]
    pub held_out_eval: serde_json::Value,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct HumanCloneModelFile {
    #[serde(default)]
    pub global_skill_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub global_switch_count: u64,
    #[serde(default)]
    pub switch_slot_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub forced_slot_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub species: BTreeMap<String, SpeciesPriorFile>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct SpeciesPriorFile {
    #[serde(default)]
    pub skill_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub switch_count: u64,
    #[serde(default)]
    pub total: u64,
}

/// 解析并校验后的内存模型（隐藏池一次加载、按局共享 `Arc`）。
#[derive(Debug, Clone)]
pub struct HumanCloneModel {
    pub schema: String,
    pub generator_version: String,
    global_skill: HashMap<String, u64>,
    global_switch: u64,
    switch_slots: [u64; 6],
    forced_slots: [u64; 6],
    species: HashMap<String, SpeciesModel>,
}

#[derive(Debug, Clone, Default)]
struct SpeciesModel {
    skills: HashMap<String, u64>,
    switch_count: u64,
}

impl HumanCloneModel {
    pub fn from_json_str(raw: &str) -> Result<Self> {
        let file: HumanClonePriorFile =
            serde_json::from_str(raw).context("human_clone_prior JSON 解析失败")?;
        if file.schema != SCHEMA {
            bail!("human_clone_prior schema 必须为 `{SCHEMA}`（实际 `{}`）", file.schema);
        }
        let mut switch_slots = [0u64; 6];
        for (k, v) in &file.model.switch_slot_counts {
            if let Ok(idx) = k.parse::<usize>() {
                if idx < 6 {
                    switch_slots[idx] = *v;
                }
            }
        }
        let mut forced_slots = [0u64; 6];
        for (k, v) in &file.model.forced_slot_counts {
            if let Ok(idx) = k.parse::<usize>() {
                if idx < 6 {
                    forced_slots[idx] = *v;
                }
            }
        }
        let species = file
            .model
            .species
            .into_iter()
            .map(|(name, p)| {
                (
                    name,
                    SpeciesModel {
                        skills: p.skill_counts.into_iter().collect(),
                        switch_count: p.switch_count,
                    },
                )
            })
            .collect();
        Ok(Self {
            schema: file.schema,
            generator_version: file.generator_version,
            global_skill: file.model.global_skill_counts.into_iter().collect(),
            global_switch: file.model.global_switch_count,
            switch_slots,
            forced_slots,
            species,
        })
    }

    pub fn load_path(path: &Path) -> Result<Self> {
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("读取 human_clone_prior 失败: {}", path.display()))?;
        Self::from_json_str(&raw)
    }

    fn skill_count(&self, species: Option<&SpeciesModel>, skill: &str) -> u64 {
        if let Some(sp) = species {
            if let Some(c) = sp.skills.get(skill) {
                return *c;
            }
        }
        self.global_skill.get(skill).copied().unwrap_or(0)
    }

    fn switch_count(&self, species: Option<&SpeciesModel>) -> u64 {
        match species {
            Some(sp) if sp.switch_count > 0 || !sp.skills.is_empty() => sp.switch_count,
            _ => self.global_switch,
        }
    }

    fn skill_total(&self, species: Option<&SpeciesModel>) -> u64 {
        match species {
            Some(sp) if !sp.skills.is_empty() => sp.skills.values().sum(),
            _ => self.global_skill.values().sum(),
        }
    }
}

/// 人类行为克隆臂。
pub struct HumanCloneAgent {
    model: Arc<HumanCloneModel>,
    seed: Option<u64>,
    call_counter: u64,
}

impl HumanCloneAgent {
    pub fn new(model: Arc<HumanCloneModel>, seed: Option<u64>) -> Self {
        Self {
            model,
            seed,
            call_counter: 0,
        }
    }

    pub fn set_seed(&mut self, seed: Option<u64>) {
        self.seed = seed;
        self.call_counter = 0;
    }

    pub fn model(&self) -> &HumanCloneModel {
        &self.model
    }

    fn next_rng(&mut self, state: &BattleState) -> SimpleRng {
        self.call_counter = self.call_counter.wrapping_add(1);
        match self.seed {
            Some(seed) => {
                let mixed = seed
                    ^ ((state.turn as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
                    ^ (self.call_counter.wrapping_mul(0xBF58_476D_1CE4_E5B9));
                SimpleRng::from_seed((mixed ^ (mixed >> 32)) as u32)
            }
            None => SimpleRng::from_entropy(),
        }
    }

    /// 选一个合法动作；永远返回 `legal_actions` 中的成员。
    pub fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let actions = LegalActionGenerator.generate_actions(state, side_idx);
        if actions.is_empty() {
            return None;
        }
        let mut rng = self.next_rng(state);
        let all_switch = actions
            .iter()
            .all(|a| matches!(a, BattleAction::SwitchPet { .. }));
        if all_switch {
            let weights: Vec<f64> = actions
                .iter()
                .map(|a| match a {
                    BattleAction::SwitchPet { pet_index, .. } => {
                        self.model.forced_slots.get(*pet_index).copied().unwrap_or(0) as f64 + 1.0
                    }
                    _ => 1.0,
                })
                .collect();
            return Some(pick_weighted(&actions, &weights, rng.next_f64()));
        }

        let pet = state
            .sides
            .get(side_idx)
            .and_then(|s| s.pets.get(s.current_idx));
        let species_name = pet.map(|p| p.spec.name.clone());
        let species = species_name
            .as_deref()
            .and_then(|n| self.model.species.get(n));
        let skill_total = self.model.skill_total(species);
        let switch_total = self.model.switch_count(species);

        // 类别质量（拉普拉斯平滑，避免「未见过的物种/技能」把某类封死）。
        let skill_mass = skill_total as f64 + 1.0;
        let switch_mass = switch_total as f64 + 1.0;

        // 先按类别累加原始权重，再按类别质量缩放。
        let mut skill_raw = vec![0.0f64; actions.len()];
        let mut switch_raw = vec![0.0f64; actions.len()];
        let mut other_raw = vec![0.0f64; actions.len()];
        let runtime_skills = pet.map(|p| p.runtime_skills()).unwrap_or_default();
        let mut skill_sum = 0.0f64;
        let mut switch_sum = 0.0f64;
        for (i, a) in actions.iter().enumerate() {
            match a {
                BattleAction::UseSkill { skill_index, .. } => {
                    let name = runtime_skills
                        .get(*skill_index)
                        .map(|s| s.name.as_str())
                        .unwrap_or("");
                    let c = self.model.skill_count(species, name) as f64;
                    let raw = c + 0.1;
                    skill_raw[i] = raw;
                    skill_sum += raw;
                }
                BattleAction::SwitchPet { pet_index, .. } => {
                    let raw = self.model.switch_slots.get(*pet_index).copied().unwrap_or(0) as f64
                        + 0.1;
                    switch_raw[i] = raw;
                    switch_sum += raw;
                }
                BattleAction::ResonanceOnly | BattleAction::Wait => {
                    other_raw[i] = 0.01;
                }
            }
        }
        let mut weights = vec![0.0f64; actions.len()];
        for i in 0..actions.len() {
            weights[i] = other_raw[i]
                + if skill_sum > 0.0 {
                    skill_mass * skill_raw[i] / skill_sum
                } else {
                    0.0
                }
                + if switch_sum > 0.0 {
                    switch_mass * switch_raw[i] / switch_sum
                } else {
                    0.0
                };
        }
        if weights.iter().all(|w| *w <= 0.0) {
            return Some(actions[rng.gen_index(actions.len())].clone());
        }
        Some(pick_weighted(&actions, &weights, rng.next_f64()))
    }
}

fn pick_weighted(actions: &[BattleAction], weights: &[f64], u: f64) -> BattleAction {
    let total: f64 = weights.iter().sum();
    if total <= 0.0 {
        return actions[0].clone();
    }
    let target = u * total;
    let mut acc = 0.0;
    for (a, w) in actions.iter().zip(weights.iter()) {
        acc += *w;
        if target < acc {
            return a.clone();
        }
    }
    actions[actions.len() - 1].clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn prior_json() -> String {
        r#"{
          "schema": "human_clone_prior/v1",
          "generator_version": "test",
          "model": {
            "global_skill_counts": {"撞击": 4},
            "global_switch_count": 1,
            "switch_slot_counts": {"0": 3, "1": 1},
            "forced_slot_counts": {"0": 1, "1": 5},
            "species": {
              "我方A": {"skill_counts": {"撞击": 10, "猛击": 1}, "switch_count": 1, "total": 12}
            }
          }
        }"#
        .to_string()
    }

    fn test_state() -> BattleState {
        let skill = |name: &str, power: i32| BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        };
        let pet = |name: &str, skills: Vec<BattleSkillSpec>| {
            let spec = BattlePetSpec {
                name: name.to_string(),
                skills,
                ..Default::default()
            };
            PetBattleState {
                spec,
                current_hp: 200,
                max_hp: 200,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            }
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![
                        pet("我方A", vec![skill("撞击", 40), skill("猛击", 50)]),
                        pet("我方B", vec![skill("撞击", 40)]),
                    ],
                    current_idx: 0,
                    lives: 2,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![pet("敌方A", vec![skill("水枪", 40)])],
                    current_idx: 0,
                    lives: 2,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    #[test]
    fn deterministic_and_legal() {
        let model = Arc::new(HumanCloneModel::from_json_str(&prior_json()).unwrap());
        let state = test_state();
        let legal: Vec<String> = LegalActionGenerator
            .generate_actions(&state, 0)
            .iter()
            .map(|a| format!("{a:?}"))
            .collect();
        let run = || {
            let mut a = HumanCloneAgent::new(model.clone(), Some(7));
            let picks: Vec<String> = (0..20)
                .map(|_| format!("{:?}", a.search(&state, 0).unwrap()))
                .collect();
            picks
        };
        let p1 = run();
        let p2 = run();
        assert_eq!(p1, p2, "同 seed 同状态序列必须逐值一致");
        assert!(p1.iter().all(|p| legal.contains(p)), "所选动作必须在合法集内");
    }

    #[test]
    fn rejects_wrong_schema() {
        let bad = r#"{"schema":"other/v1","model":{}}"#;
        assert!(HumanCloneModel::from_json_str(bad).is_err());
    }
}
