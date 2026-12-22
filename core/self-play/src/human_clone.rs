//! 人类行为克隆臂（ADR-486 Batch B · 仅内部评测；v2 为 2026-12-22 能力线增量）。
//!
//! ## 当前实际实现效果
//! - **v1（频率型行为先验，不是神经 BC）**：读取 `human_clone_prior/v1` 聚合产物
//!   （`tools/ml/build_human_clone_prior.py` 从 ADR-479 双视角语料生成；只含物种名 /
//!   技能名 / 槽位计数，无 uin / 昵称原文）。决策：始终从引擎 `LegalActionGenerator`
//!   的合法动作集中选一个：
//!   1. 强制补位（合法集全为 `SwitchPet`）：按 `forced_slot_counts[pet_index]` 加权采样；
//!   2. 行动选择：当前出战物种（`spec.name`）的 `skill_counts` / `switch_count` 作为
//!      技能类 vs 换人类先验；技能动作按 `skill_counts[技能名]` 加权、换人动作按
//!      `switch_slot_counts[pet_index]` 加权；物种缺条目时回退全局计数；未命中技能
//!      用拉普拉斯平滑（+0.1）保留小概率；`ResonanceOnly` / `Wait` 仅给极小权重。
//! - **v2（可选状态条件重加权）**：`human_clone_prior/v2` 的 `state_model` 给出
//!   `P(技能类别 | 公开状态/己方约束)`（6 类 physical/magical/status/defense/ju_neng/other）；
//!   对每个合法技能动作，把 v1 原始权重乘以 `P_model(class) / class_prior`（似然比，
//!   与 P0.2 离线 hybrid 候选同式），不改变 skill vs switch 的类别总质量；无 `state_model`
//!   或状态缺失时行为与 v1 完全一致。特征只用双方在场公开状态 + 己方技能栏（见
//!   `StateConditioningModel::build_features`；不读对手隐藏配置/历史）。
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
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::BattleState;

/// 产物 schema 版本（v1 纯频率先验；v2 = v1 + 可选 `state_model`）。
pub const SCHEMA: &str = "human_clone_prior/v1";
pub const SCHEMA_V2: &str = "human_clone_prior/v2";
pub const STATE_MODEL_SCHEMA: &str = "human_clone_state_model/v1";
/// 状态条件模型的固定类别顺序（与导出脚本一致）。
pub const STATE_MODEL_CLASSES: [&str; 6] =
    ["physical", "magical", "status", "defense", "ju_neng", "other"];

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
    #[serde(default)]
    pub state_model: Option<StateModelFile>,
}

/// 状态条件模型文件（`human_clone_state_model/v1`）：标准化参数 + 6 类线性权重 + 物种词表。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct StateModelFile {
    pub schema: String,
    #[serde(default)]
    pub generator_version: String,
    #[serde(default)]
    pub feature_spec_version: String,
    pub feature_dim: usize,
    pub classes: Vec<String>,
    #[serde(default)]
    pub top_species: usize,
    #[serde(default)]
    pub species_vocab: Vec<String>,
    pub mean: Vec<f64>,
    pub std: Vec<f64>,
    pub weights: Vec<Vec<f64>>,
    pub bias: Vec<f64>,
    #[serde(default)]
    pub class_prior: Vec<f64>,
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
    state_model: Option<StateConditioningModel>,
}

#[derive(Debug, Clone, Default)]
struct SpeciesModel {
    skills: HashMap<String, u64>,
    switch_count: u64,
}

/// 解析并校验后的状态条件模型（`human_clone_state_model/v1`）。
#[derive(Debug, Clone)]
struct StateConditioningModel {
    feature_dim: usize,
    top_species: usize,
    species_vocab: HashMap<String, usize>,
    mean: Vec<f64>,
    std: Vec<f64>,
    weights: Vec<Vec<f64>>,
    bias: Vec<f64>,
    class_prior: Vec<f64>,
}

impl StateConditioningModel {
    fn from_file(f: StateModelFile) -> Result<Self> {
        if f.schema != STATE_MODEL_SCHEMA {
            bail!(
                "state_model schema 必须为 `{STATE_MODEL_SCHEMA}`（实际 `{}`）",
                f.schema
            );
        }
        let classes_ok = f.classes.len() == STATE_MODEL_CLASSES.len()
            && f.classes
                .iter()
                .zip(STATE_MODEL_CLASSES.iter())
                .all(|(a, b)| a == b);
        if !classes_ok {
            bail!("state_model classes 必须为 {:?}（实际 {:?}）", STATE_MODEL_CLASSES, f.classes);
        }
        let expected_dim = 30usize
            .checked_add(2usize.saturating_mul(f.top_species.saturating_add(1)))
            .ok_or_else(|| anyhow::anyhow!("state_model feature_dim 计算溢出"))?;
        if f.feature_dim != expected_dim || f.species_vocab.len() != f.top_species {
            bail!(
                "state_model 维度不符：feature_dim={} 期望 {}（top_species={} / vocab={}）",
                f.feature_dim,
                expected_dim,
                f.top_species,
                f.species_vocab.len()
            );
        }
        if f.mean.len() != f.feature_dim || f.std.len() != f.feature_dim {
            bail!("state_model mean/std 长度必须等于 feature_dim {}", f.feature_dim);
        }
        if f.weights.len() != STATE_MODEL_CLASSES.len()
            || f.bias.len() != STATE_MODEL_CLASSES.len()
            || f.class_prior.len() != STATE_MODEL_CLASSES.len()
        {
            bail!("state_model weights/bias/class_prior 必须为 {} 类", STATE_MODEL_CLASSES.len());
        }
        for (c, row) in f.weights.iter().enumerate() {
            if row.len() != f.feature_dim {
                bail!("state_model weights[{c}] 长度 {} ≠ feature_dim {}", row.len(), f.feature_dim);
            }
            if row.iter().any(|v| !v.is_finite()) {
                bail!("state_model weights[{c}] 含非有限值");
            }
        }
        if f.mean
            .iter()
            .chain(f.std.iter())
            .chain(f.bias.iter())
            .chain(f.class_prior.iter())
            .any(|v| !v.is_finite())
        {
            bail!("state_model mean/std/bias/class_prior 含非有限值");
        }
        let mut vocab = HashMap::new();
        for (i, name) in f.species_vocab.iter().enumerate() {
            if !name.is_empty() {
                vocab.entry(name.clone()).or_insert(i);
            }
        }
        Ok(Self {
            feature_dim: f.feature_dim,
            top_species: f.top_species,
            species_vocab: vocab,
            mean: f.mean,
            std: f.std,
            weights: f.weights,
            bias: f.bias,
            class_prior: f.class_prior,
        })
    }

    /// 构造状态特征（顺序与 `docs/evals/advisor/human_clone_state_model_v1.json` 的
    /// `feature_names` 一致；仅用双方在场公开状态 + 己方技能栏）。
    fn build_features(
        &self,
        state: &BattleState,
        side_idx: usize,
        my_skills: &[BattleSkillSpec],
    ) -> Option<Vec<f64>> {
        if side_idx > 1 || state.sides.len() < 2 {
            return None;
        }
        let opp_idx = 1 - side_idx;
        let my_side = state.sides.get(side_idx)?;
        let opp_side = state.sides.get(opp_idx)?;
        let my_pet = my_side.pets.get(my_side.current_idx)?;
        let opp_pet = opp_side.pets.get(opp_side.current_idx)?;
        let alive = |side: &battle_core::models::battle_state::BattleSide| -> f64 {
            side.pets
                .iter()
                .filter(|p| !p.fainted && p.current_hp > 0 && !p.is_placeholder)
                .count()
                .min(6) as f64
                / 6.0
        };
        fn ebin(e: i32) -> usize {
            if e <= 1 {
                0
            } else if e <= 3 {
                1
            } else if e <= 5 {
                2
            } else if e <= 7 {
                3
            } else {
                4
            }
        }
        fn hbin(h: i32) -> usize {
            if h <= 100 {
                0
            } else if h <= 250 {
                1
            } else if h <= 400 {
                2
            } else {
                3
            }
        }
        let mut out = vec![0.0f64; self.feature_dim];
        out[0] = state.turn.clamp(0, 40) as f64 / 40.0;
        out[1] = my_pet.current_hp.clamp(0, 500) as f64 / 500.0;
        out[2] = my_pet.energy.clamp(0, 10) as f64 / 10.0;
        out[3] = alive(my_side);
        out[4] = opp_pet.current_hp.clamp(0, 500) as f64 / 500.0;
        out[5] = opp_pet.energy.clamp(0, 10) as f64 / 10.0;
        out[6] = alive(opp_side);
        out[7 + ebin(my_pet.energy)] = 1.0;
        out[12 + ebin(opp_pet.energy)] = 1.0;
        out[17 + hbin(my_pet.current_hp)] = 1.0;
        out[21 + hbin(opp_pet.current_hp)] = 1.0;

        let mut n_own = 0usize;
        let mut n_cd = 0usize;
        let mut n_aff = 0usize;
        let mut n_aff_atk = 0usize;
        let mut n_def_ready = 0usize;
        for sk in my_skills {
            n_own += 1;
            let cd = my_pet.skill_cooldowns.get(&sk.name).copied().unwrap_or(0);
            let cat = sk.category.as_str();
            let affordable = sk.energy_cost <= my_pet.energy;
            if cd > 0 {
                n_cd += 1;
            }
            if affordable {
                n_aff += 1;
                if cat == "physical" || cat == "magical" {
                    n_aff_atk += 1;
                }
            }
            if cat == "defense" && cd <= 0 {
                n_def_ready += 1;
            }
        }
        out[25] = n_own.min(6) as f64 / 6.0;
        out[26] = n_cd.min(4) as f64 / 4.0;
        out[27] = n_aff.min(6) as f64 / 6.0;
        out[28] = n_aff_atk.min(4) as f64 / 4.0;
        out[29] = n_def_ready.min(4) as f64 / 4.0;

        let block = self.top_species + 1;
        let other = self.top_species;
        let si = self.species_vocab.get(&my_pet.spec.name).copied().unwrap_or(other);
        if 30 + si < out.len() {
            out[30 + si] = 1.0;
        }
        let oi = self.species_vocab.get(&opp_pet.spec.name).copied().unwrap_or(other);
        if 30 + block + oi < out.len() {
            out[30 + block + oi] = 1.0;
        }
        Some(out)
    }

    fn class_probs(&self, feats: &[f64]) -> Vec<f64> {
        let d = self.feature_dim;
        let nc = self.weights.len();
        if feats.len() != d || nc == 0 {
            return vec![0.0; nc];
        }
        let mut z = vec![0.0f64; d];
        for i in 0..d {
            let s = if self.std[i] > 0.0 { self.std[i] } else { 1.0 };
            z[i] = (feats[i] - self.mean[i]) / s;
        }
        let mut logits = vec![0.0f64; nc];
        for c in 0..nc {
            let mut v = self.bias[c];
            for i in 0..d {
                v += self.weights[c][i] * z[i];
            }
            logits[c] = v;
        }
        let m = logits.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let ex: Vec<f64> = logits.iter().map(|v| (v - m).exp()).collect();
        let sum: f64 = ex.iter().sum();
        if !sum.is_finite() || sum <= 0.0 {
            return vec![0.0; nc];
        }
        ex.into_iter().map(|v| v / sum).collect()
    }

    fn class_index_for_skill(skill: &BattleSkillSpec) -> usize {
        if skill.name == "聚能" {
            return 4;
        }
        match skill.category.as_str() {
            "physical" => 0,
            "magical" => 1,
            "status" => 2,
            "defense" => 3,
            _ => 5,
        }
    }

    fn ratio_for_class(&self, probs: &[f64], class_idx: usize) -> f64 {
        let p = probs.get(class_idx).copied().unwrap_or(0.0);
        let prior = self.class_prior.get(class_idx).copied().unwrap_or(0.0);
        let ratio = p / prior.max(1e-9);
        if ratio.is_finite() && ratio > 0.0 {
            ratio
        } else {
            1.0
        }
    }
}

impl HumanCloneModel {
    pub fn from_json_str(raw: &str) -> Result<Self> {
        let file: HumanClonePriorFile =
            serde_json::from_str(raw).context("human_clone_prior JSON 解析失败")?;
        if file.schema != SCHEMA && file.schema != SCHEMA_V2 {
            bail!(
                "human_clone_prior schema 必须为 `{SCHEMA}` 或 `{SCHEMA_V2}`（实际 `{}`）",
                file.schema
            );
        }
        let state_model = match file.state_model {
            Some(sm) => Some(StateConditioningModel::from_file(sm)?),
            None => None,
        };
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
            state_model,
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

    /// 当前状态下各合法动作的未归一化权重（与 `HumanCloneAgent::search` 同源单点）。
    ///
    /// 返回 `(legal_actions, weights)`，与引擎 `LegalActionGenerator` 顺序一致；无合法动作
    /// 返回 `None`。权重全 ≤0（极端退化）时回退均匀权重（显式可观测，不 panic）。
    /// v2 状态条件似然比只用公开状态/己方技能栏特征（`StateConditioningModel::build_features`）。
    pub fn action_distribution(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<(Vec<BattleAction>, Vec<f64>)> {
        let actions = LegalActionGenerator.generate_actions(state, side_idx);
        if actions.is_empty() {
            return None;
        }
        let all_switch = actions
            .iter()
            .all(|a| matches!(a, BattleAction::SwitchPet { .. }));
        if all_switch {
            let weights: Vec<f64> = actions
                .iter()
                .map(|a| match a {
                    BattleAction::SwitchPet { pet_index, .. } => {
                        self.forced_slots.get(*pet_index).copied().unwrap_or(0) as f64 + 1.0
                    }
                    _ => 1.0,
                })
                .collect();
            return Some((actions, weights));
        }

        let pet = state
            .sides
            .get(side_idx)
            .and_then(|s| s.pets.get(s.current_idx));
        let species_name = pet.map(|p| p.spec.name.clone());
        let species = species_name
            .as_deref()
            .and_then(|n| self.species.get(n));
        let skill_total = self.skill_total(species);
        let switch_total = self.switch_count(species);

        // 类别质量（拉普拉斯平滑，避免「未见过的物种/技能」把某类封死）。
        let skill_mass = skill_total as f64 + 1.0;
        let switch_mass = switch_total as f64 + 1.0;

        // 先按类别累加原始权重，再按类别质量缩放。
        let mut skill_raw = vec![0.0f64; actions.len()];
        let mut switch_raw = vec![0.0f64; actions.len()];
        let mut other_raw = vec![0.0f64; actions.len()];
        let runtime_skills = pet.map(|p| p.runtime_skills()).unwrap_or_default();
        // v2：状态条件类别似然比（仅在加载 state_model 且状态齐全时启用；否则与 v1 相同）。
        let state_probs: Option<Vec<f64>> = self.state_model.as_ref().and_then(|sm| {
            let feats = sm.build_features(state, side_idx, &runtime_skills)?;
            let probs = sm.class_probs(&feats);
            if probs.iter().sum::<f64>() > 0.0 {
                Some(probs)
            } else {
                None
            }
        });
        let mut skill_sum = 0.0f64;
        let mut switch_sum = 0.0f64;
        for (i, a) in actions.iter().enumerate() {
            match a {
                BattleAction::UseSkill { skill_index, .. } => {
                    let name = runtime_skills
                        .get(*skill_index)
                        .map(|s| s.name.as_str())
                        .unwrap_or("");
                    let c = self.skill_count(species, name) as f64;
                    let mut raw = c + 0.1;
                    if let (Some(sm), Some(probs)) = (self.state_model.as_ref(), state_probs.as_ref())
                    {
                        if let Some(skill) = runtime_skills.get(*skill_index) {
                            let ci = StateConditioningModel::class_index_for_skill(skill);
                            raw *= sm.ratio_for_class(probs, ci);
                        }
                    }
                    skill_raw[i] = raw;
                    skill_sum += raw;
                }
                BattleAction::SwitchPet { pet_index, .. } => {
                    let raw = self.switch_slots.get(*pet_index).copied().unwrap_or(0) as f64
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
            let n = actions.len();
            weights = vec![1.0 / n as f64; n];
        }
        Some((actions, weights))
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
        let (actions, weights) = self.model.action_distribution(state, side_idx)?;
        let mut rng = self.next_rng(state);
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

    fn v2_prior_json() -> String {
        let dim = 32usize; // top_species=0 => 30 + 2*(0+1)
        let mut weights = vec![vec![0.0f64; dim]; 6];
        weights[2][2] = 2.0; // status 类对 energy 特征敏感（测试用）
        let v1: serde_json::Value = serde_json::from_str(&prior_json()).unwrap();
        let mut v = v1;
        v["schema"] = serde_json::json!("human_clone_prior/v2");
        v["state_model"] = serde_json::json!({
            "schema": STATE_MODEL_SCHEMA,
            "generator_version": "test-v2",
            "feature_spec_version": "v1",
            "feature_dim": dim,
            "classes": STATE_MODEL_CLASSES,
            "top_species": 0,
            "species_vocab": [],
            "mean": vec![0.0f64; dim],
            "std": vec![1.0f64; dim],
            "weights": weights,
            "bias": vec![0.0f64; 6],
            "class_prior": vec![1.0f64 / 6.0; 6]
        });
        v.to_string()
    }

    #[test]
    fn v2_state_model_loads_features_and_probs() {
        let model = HumanCloneModel::from_json_str(&v2_prior_json()).unwrap();
        let sm = model.state_model.as_ref().expect("v2 应加载 state_model");
        let state = test_state();
        let pet = &state.sides[0].pets[0];
        let skills = pet.runtime_skills();
        let feats = sm.build_features(&state, 0, &skills).expect("features");
        assert_eq!(feats.len(), sm.feature_dim);
        // 特征顺序锁定（与导出脚本 feature_names 一致）
        assert!((feats[0] - 1.0 / 40.0).abs() < 1e-12, "round_norm");
        assert!((feats[1] - 200.0 / 500.0).abs() < 1e-12, "hp_self_500");
        assert!((feats[2] - 1.0).abs() < 1e-12, "en_self_10");
        let probs = sm.class_probs(&feats);
        assert_eq!(probs.len(), 6);
        assert!((probs.iter().sum::<f64>() - 1.0).abs() < 1e-9);
        assert!(probs[2] > probs[0], "status logit 应高于 physical");
    }

    #[test]
    fn v2_rejects_bad_state_model() {
        // 维度不符
        let mut v: serde_json::Value = serde_json::from_str(&v2_prior_json()).unwrap();
        v["state_model"]["feature_dim"] = serde_json::json!(31);
        assert!(HumanCloneModel::from_json_str(&v.to_string()).is_err());
        // 类别顺序不符
        let mut v2: serde_json::Value = serde_json::from_str(&v2_prior_json()).unwrap();
        v2["state_model"]["classes"] = serde_json::json!(["physical", "magical"]);
        assert!(HumanCloneModel::from_json_str(&v2.to_string()).is_err());
    }

    #[test]
    fn v2_deterministic_and_legal() {
        let model = Arc::new(HumanCloneModel::from_json_str(&v2_prior_json()).unwrap());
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
        assert_eq!(p1, run(), "v2 同 seed 同状态序列必须逐值一致");
        assert!(p1.iter().all(|p| legal.contains(p)), "v2 所选动作必须在合法集内");
    }

    #[test]
    fn v1_has_no_state_model() {
        let model = HumanCloneModel::from_json_str(&prior_json()).unwrap();
        assert!(model.state_model.is_none());
    }

    #[test]
    fn action_distribution_is_normalized_and_legal() {
        for raw in [prior_json(), v2_prior_json()] {
            let model = HumanCloneModel::from_json_str(&raw).unwrap();
            let state = test_state();
            let (actions, weights) = model.action_distribution(&state, 0).expect("dist");
            let legal = LegalActionGenerator.generate_actions(&state, 0);
            assert_eq!(actions, legal);
            assert_eq!(weights.len(), actions.len());
            assert!(weights.iter().all(|w| w.is_finite() && *w > 0.0));
            let sum: f64 = weights.iter().sum();
            assert!(sum > 0.0);
        }
    }
}
