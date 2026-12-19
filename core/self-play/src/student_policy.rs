//! 风格 student 纯策略 agent + 同候选均匀 policy 对照（ADR-505 优先级 2 行为闸）。
//!
//! ## 当前实际实现效果
//! - [`StudentPolicyAgent`]：**只消费 policy 头**（无 MCTS / rollout / 画像特征），
//!   每决策用公开观测可见性（`BeliefObservationTracker` protocol_roster_v1，与
//!   `StyleAgent` 信念链路 / teacher 轨迹采集同口径）编码 `features_observed`
//!   （`StateEncoder::encode_observed`），经 `PolicyNetClient`（ONNX 61 槽 logits）取
//!   **合法动作按 `action_slot` 掩码后的 argmax**（并列按合法动作序）。
//!   - `action_selection` 与 `forced_switch` 共用同一决策入口；强制换人从 `LegalActionGenerator`
//!     的候选换人动作中选，返回 `Some(pet_index)`。
//!   - 降级（显式计数，不静默）：无合法动作返回 None；特征维度不符 / 空 logits /
//!     无可用槽位时退回合法动作首个并记录 `fallback_reasons`。
//!   - 特征编码只走公开曝光快照（`reveals_from_visibility`），不读隐藏真值（L1-020）。
//! - [`UniformPolicyAgent`]：**同候选均匀 policy**（ADR-242 B 方案同款干净对照）——
//!   `action_selection` 在 `LegalActionGenerator` 全合法动作上按注入 RNG 均匀抽取，
//!   `forced_switch` 在 `alive_indices` 上均匀抽取；确定性由 runner 注入 RNG 种子决定。
//! - 仅用于行为闸评估，不是产品默认 agent；不改引擎数值/规则/既有 StyleAgent 路径。

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use battle_ai::perception::belief::world_search::{
    BeliefObservationTracker, BeliefVisibilityPolicy,
};
use battle_ai::rng::SimpleRng;
use battle_ai::value_network::PolicyNetClient;
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::{action_slot, BattleAction, ACTION_SLOT_COUNT};
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::StateEncoder;
use serde::Serialize;

use crate::observed_reveals::reveals_from_visibility;

/// student policy 行为闸统计（可序列化，report 汇总）。
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct StudentPolicyStats {
    pub decisions: u64,
    pub action_selection: u64,
    pub forced_switch: u64,
    pub fallbacks: u64,
    pub fallback_reasons: BTreeMap<String, u64>,
    pub empty_logits: u64,
    pub chosen_skill: u64,
    pub chosen_switch: u64,
    pub chosen_resonance_only: u64,
    pub chosen_wait: u64,
}

impl StudentPolicyStats {
    pub fn merge(&mut self, other: &Self) {
        self.decisions += other.decisions;
        self.action_selection += other.action_selection;
        self.forced_switch += other.forced_switch;
        self.fallbacks += other.fallbacks;
        for (k, v) in &other.fallback_reasons {
            *self.fallback_reasons.entry(k.clone()).or_insert(0) += *v;
        }
        self.empty_logits += other.empty_logits;
        self.chosen_skill += other.chosen_skill;
        self.chosen_switch += other.chosen_switch;
        self.chosen_resonance_only += other.chosen_resonance_only;
        self.chosen_wait += other.chosen_wait;
    }

    fn record_fallback(&mut self, reason: &str) {
        self.fallbacks += 1;
        *self.fallback_reasons.entry(reason.to_string()).or_insert(0) += 1;
    }

    fn record_choice(&mut self, action: &BattleAction) {
        match action {
            BattleAction::UseSkill { .. } => self.chosen_skill += 1,
            BattleAction::SwitchPet { .. } => self.chosen_switch += 1,
            BattleAction::ResonanceOnly => self.chosen_resonance_only += 1,
            BattleAction::Wait => self.chosen_wait += 1,
        }
    }
}

/// 风格 student 纯策略机体（无搜索；policy 头 logits 合法动作槽位 argmax）。
pub struct StudentPolicyAgent {
    client: Arc<dyn PolicyNetClient + Send + Sync>,
    tracker: BeliefObservationTracker,
    feature_dim: usize,
    stats: StudentPolicyStats,
}

impl StudentPolicyAgent {
    pub fn new(client: Arc<dyn PolicyNetClient + Send + Sync>, feature_dim: usize) -> Self {
        Self {
            client,
            tracker: BeliefObservationTracker::new(BeliefVisibilityPolicy::ProtocolRoster),
            feature_dim,
            stats: StudentPolicyStats::default(),
        }
    }

    pub fn stats(&self) -> &StudentPolicyStats {
        &self.stats
    }

    /// 纯策略无随机流（保留接口与 StyleAgent/runner 同形）。
    pub fn set_seed(&mut self, _seed: u64) {}

    pub fn observe_opponent_action(&mut self, action: &BattleAction) {
        self.tracker.observe_opponent_action(action);
    }

    pub fn observe_opponent_cast(&mut self, slot: usize, face_index: usize, skill_name: &str) {
        self.tracker.observe_cast(slot, face_index, skill_name);
    }

    /// 统一决策：公开可见性编码 → policy logits → 合法动作 `action_slot` 掩码 argmax。
    fn choose(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        self.stats.decisions += 1;
        self.tracker.observe_state(state, side_idx);
        let visibility = self.tracker.visibility();
        let reveals = reveals_from_visibility(side_idx, &visibility);
        let features = StateEncoder.encode_observed(state, side_idx, &reveals, None);
        let legal = LegalActionGenerator.generate_actions(state, side_idx);
        if legal.is_empty() {
            self.stats.record_fallback("no_legal_actions");
            return None;
        }
        if features.len() != self.feature_dim {
            self.stats.record_fallback("feature_dim_mismatch");
            return Some(legal[0].clone());
        }
        let logits = self.client.logits(&features);
        if logits.is_empty() {
            self.stats.empty_logits += 1;
            self.stats.record_fallback("empty_logits");
            return Some(legal[0].clone());
        }
        if logits.len() < ACTION_SLOT_COUNT as usize {
            self.stats.record_fallback("logits_len_mismatch");
            return Some(legal[0].clone());
        }
        let mut best: Option<(f64, usize)> = None;
        for (i, action) in legal.iter().enumerate() {
            let Some(slot) = action_slot(action) else {
                continue;
            };
            let Some(&logit) = logits.get(slot as usize) else {
                continue;
            };
            if !logit.is_finite() {
                continue;
            }
            // 严格大于：并列保留合法动作序靠前者（确定性 tie-break）。
            if best.map_or(true, |(best_logit, _)| logit > best_logit) {
                best = Some((logit, i));
            }
        }
        match best {
            Some((_, idx)) => {
                let action = legal[idx].clone();
                self.stats.record_choice(&action);
                Some(action)
            }
            None => {
                self.stats.record_fallback("no_slotted_legal_action");
                let action = legal[0].clone();
                self.stats.record_choice(&action);
                Some(action)
            }
        }
    }

    pub fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        self.stats.action_selection += 1;
        self.choose(state, side_idx)
    }

    /// 强制换人：同一 policy 头在合法换人候选上 argmax；返回存活槽位。
    pub fn choose_forced_switch(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        alive_indices: &[usize],
    ) -> Option<usize> {
        self.stats.forced_switch += 1;
        if alive_indices.is_empty() {
            self.stats.record_fallback("no_alive_indices");
            return None;
        }
        let Some(action) = self.choose(state, side_idx) else {
            self.stats.record_fallback("no_forced_action");
            return Some(alive_indices[0]);
        };
        match action {
            BattleAction::SwitchPet { pet_index, .. } if alive_indices.contains(&pet_index) => {
                Some(pet_index)
            }
            _ => {
                self.stats.record_fallback("forced_choice_not_alive_switch");
                Some(alive_indices[0])
            }
        }
    }
}

/// 同候选均匀 policy 统计。
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct UniformPolicyStats {
    pub decisions: u64,
    pub action_selection: u64,
    pub forced_switch: u64,
    pub fallbacks_no_legal: u64,
}

impl UniformPolicyStats {
    pub fn merge(&mut self, other: &Self) {
        self.decisions += other.decisions;
        self.action_selection += other.action_selection;
        self.forced_switch += other.forced_switch;
        self.fallbacks_no_legal += other.fallbacks_no_legal;
    }
}

/// 同候选均匀 policy（行为闸干净对照：无搜索、无特征、合法动作内均匀随机）。
pub struct UniformPolicyAgent {
    stats: UniformPolicyStats,
}

impl Default for UniformPolicyAgent {
    fn default() -> Self {
        Self::new()
    }
}

impl UniformPolicyAgent {
    pub fn new() -> Self {
        Self {
            stats: UniformPolicyStats::default(),
        }
    }

    pub fn stats(&self) -> &UniformPolicyStats {
        &self.stats
    }

    pub fn set_seed(&mut self, _seed: u64) {}

    pub fn observe_opponent_action(&mut self, _action: &BattleAction) {}

    pub fn observe_opponent_cast(&mut self, _slot: usize, _face_index: usize, _skill_name: &str) {}

    pub fn search(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> Option<BattleAction> {
        self.stats.decisions += 1;
        self.stats.action_selection += 1;
        let legal = LegalActionGenerator.generate_actions(state, side_idx);
        if legal.is_empty() {
            self.stats.fallbacks_no_legal += 1;
            return None;
        }
        let idx = (rng.next_u32() as usize) % legal.len();
        Some(legal[idx].clone())
    }

    pub fn choose_forced_switch(
        &mut self,
        _state: &BattleState,
        _side_idx: usize,
        alive_indices: &[usize],
        rng: &mut SimpleRng,
    ) -> Option<usize> {
        self.stats.decisions += 1;
        self.stats.forced_switch += 1;
        if alive_indices.is_empty() {
            self.stats.fallbacks_no_legal += 1;
            return None;
        }
        let idx = (rng.next_u32() as usize) % alive_indices.len();
        Some(alive_indices[idx])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::{BattleSide, PendingSwitchRequest};
    use battle_core::models::pet_battle_state::PetBattleState;

    struct FixedClient(Vec<f64>);

    impl PolicyNetClient for FixedClient {
        fn logits(&self, _features: &[f64]) -> Vec<f64> {
            self.0.clone()
        }
    }

    struct EmptyClient;

    impl PolicyNetClient for EmptyClient {
        fn logits(&self, _features: &[f64]) -> Vec<f64> {
            Vec::new()
        }
    }

    struct RecordingClient {
        last_features: Mutex<Vec<Vec<f64>>>,
    }

    impl PolicyNetClient for RecordingClient {
        fn logits(&self, features: &[f64]) -> Vec<f64> {
            self.last_features.lock().unwrap().push(features.to_vec());
            vec![0.0; ACTION_SLOT_COUNT as usize]
        }
    }

    fn fixture_skill(name: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("id-{name}"),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: if power > 0 {
                "physical".into()
            } else {
                "status".into()
            },
            energy_cost: 1,
            ..Default::default()
        }
    }

    fn fixture_pet(name: &str, id: i32, skills: &[&str]) -> PetBattleState {
        let stats = PetStatsSpec {
            hp: 200,
            attack: 80,
            magic_attack: 80,
            defense: 80,
            magic_defense: 80,
            speed: 100,
        };
        let spec = BattlePetSpec {
            id: format!("fixture_pet_{id}"),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            stats,
            base_stats: stats,
            skills: skills.iter().map(|s| fixture_skill(s, 60)).collect(),
            ..Default::default()
        };
        PetBattleState::new(spec, id, 200, 10, 10)
    }

    fn fixture_state() -> BattleState {
        let skills = ["fixture_qi", "fixture_shou", "fixture_hui", "fixture_po"];
        let side0 = BattleSide {
            pets: vec![
                fixture_pet("fixture_ao", 0, &skills),
                fixture_pet("fixture_ao2", 1, &skills),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let side1 = BattleSide {
            pets: vec![
                fixture_pet("fixture_enemy_a", 2, &skills),
                fixture_pet("fixture_enemy_b", 3, &skills),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState::new(vec![side0, side1])
    }

    #[test]
    fn student_policy_argmax_masks_to_legal_slots_and_breaks_ties_by_order() {
        let state = fixture_state();
        let legal = LegalActionGenerator.generate_actions(&state, 0);
        assert!(legal.len() >= 2);
        let second_slot = action_slot(&legal[1]).expect("合法动作应有槽位") as usize;
        let mut logits = vec![0.0; ACTION_SLOT_COUNT as usize];
        logits[second_slot] = 5.0;
        // 未合法动作的槽位给更高分，必须被合法掩码忽略。
        let used: std::collections::HashSet<usize> = legal
            .iter()
            .filter_map(|a| action_slot(a).map(|s| s as usize))
            .collect();
        let illegal_slot = (0..ACTION_SLOT_COUNT as usize)
            .find(|s| !used.contains(s))
            .expect("存在未用槽位");
        logits[illegal_slot] = 99.0;
        let mut agent = StudentPolicyAgent::new(
            Arc::new(FixedClient(logits)),
            StateEncoder::K_TOTAL_DIMENSION,
        );
        let chosen = agent.search(&state, 0).expect("应产出动作");
        assert_eq!(chosen, legal[1]);
        assert_eq!(agent.stats().action_selection, 1);
        assert_eq!(agent.stats().fallbacks, 0);

        // 全零 logits：并列保留合法动作序首个。
        let mut agent = StudentPolicyAgent::new(
            Arc::new(FixedClient(vec![0.0; ACTION_SLOT_COUNT as usize])),
            StateEncoder::K_TOTAL_DIMENSION,
        );
        assert_eq!(agent.search(&state, 0), Some(legal[0].clone()));
        assert_eq!(agent.stats().chosen_skill + agent.stats().chosen_switch + agent.stats().chosen_resonance_only + agent.stats().chosen_wait, 1);
    }

    #[test]
    fn student_policy_falls_back_on_empty_logits_and_records_reason() {
        let state = fixture_state();
        let legal = LegalActionGenerator.generate_actions(&state, 0);
        let mut agent =
            StudentPolicyAgent::new(Arc::new(EmptyClient), StateEncoder::K_TOTAL_DIMENSION);
        assert_eq!(agent.search(&state, 0), Some(legal[0].clone()));
        let stats = agent.stats();
        assert_eq!(stats.fallbacks, 1);
        assert_eq!(stats.empty_logits, 1);
        assert_eq!(stats.fallback_reasons.get("empty_logits"), Some(&1));
    }

    #[test]
    fn student_policy_forced_switch_selects_alive_switch_slot() {
        let mut state = fixture_state();
        state.sides[0].pets[0].fainted = true;
        state.pending_switch = Some(PendingSwitchRequest {
            side_idx: 0,
            alive_indices: vec![1],
            source: "faint".to_string(),
            is_faint: true,
            choice: None,
            ..Default::default()
        });
        let legal = LegalActionGenerator.generate_actions(&state, 0);
        assert_eq!(legal.len(), 1, "仅存活替补一个合法换人");
        let slot = action_slot(&legal[0]).unwrap() as usize;
        let mut logits = vec![0.0; ACTION_SLOT_COUNT as usize];
        logits[slot] = 3.0;
        let mut agent = StudentPolicyAgent::new(
            Arc::new(FixedClient(logits)),
            StateEncoder::K_TOTAL_DIMENSION,
        );
        assert_eq!(agent.choose_forced_switch(&state, 0, &[1]), Some(1));
        let stats = agent.stats();
        assert_eq!(stats.forced_switch, 1);
        assert_eq!(stats.decisions, 1);
        assert_eq!(stats.fallbacks, 0);
    }

    #[test]
    fn student_policy_features_observed_ignore_enemy_hidden_config() {
        // 两状态仅敌方后备隐藏面板不同；公开观测特征必须一致（observed 红线）。
        let a = fixture_state();
        let mut b = a.clone();
        b.sides[1].pets[1].spec.stats.attack += 60;
        b.sides[1].pets[1].spec.nature_name = Some("速度+ 物攻-".to_string());
        b.sides[1].pets[1].spec.skills.reverse();
        let client = Arc::new(RecordingClient {
            last_features: Mutex::new(Vec::new()),
        });
        let mut agent_a = StudentPolicyAgent::new(
            client.clone(),
            StateEncoder::K_TOTAL_DIMENSION,
        );
        let mut agent_b = StudentPolicyAgent::new(
            client.clone(),
            StateEncoder::K_TOTAL_DIMENSION,
        );
        let _ = agent_a.search(&a, 0);
        let _ = agent_b.search(&b, 0);
        let recorded = client.last_features.lock().unwrap();
        assert_eq!(recorded.len(), 2);
        assert_eq!(recorded[0].len(), StateEncoder::K_TOTAL_DIMENSION);
        assert_eq!(recorded[0], recorded[1], "隐藏配置不得进入 observed 特征");
    }

    #[test]
    fn uniform_policy_draws_within_legal_set_and_alive() {
        let state = fixture_state();
        let legal = LegalActionGenerator.generate_actions(&state, 0);
        let mut agent = UniformPolicyAgent::new();
        let mut rng = SimpleRng::from_seed(7);
        for _ in 0..20 {
            let action = agent.search(&state, 0, &mut rng).expect("合法动作非空");
            assert!(legal.contains(&action));
        }
        for _ in 0..20 {
            let slot = agent
                .choose_forced_switch(&state, 0, &[1, 2], &mut rng)
                .expect("alive 非空");
            assert!([1, 2].contains(&slot));
        }
        let stats = agent.stats();
        assert_eq!(stats.action_selection, 20);
        assert_eq!(stats.forced_switch, 20);
        assert_eq!(stats.decisions, 40);
        assert_eq!(stats.fallbacks_no_legal, 0);
    }
}
