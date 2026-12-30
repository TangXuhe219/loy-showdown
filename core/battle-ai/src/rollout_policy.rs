use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::{action_slot, BattleAction};
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::StateEncoder;

use crate::rng::SimpleRng;
use crate::value_network::{encode_features_for_side, PolicyNetClient, ValueNetFeatureMode};

/// Rollout 策略接口。
///
/// 在 MCTS simulation 阶段，为双方选择动作。
/// 与 [OpponentSampler] 的区别：
/// - OpponentSampler 只采样对手动作
/// - RolloutPolicy 为双方（己方和对手）都选择动作
pub trait RolloutPolicy: std::fmt::Debug {
    /// 为指定方选择一个 rollout 动作。
    fn choose_action(
        &self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction;

    /// 克隆为 Box<dyn RolloutPolicy>。
    fn box_clone(&self) -> Box<dyn RolloutPolicy>;
}

/// 纯随机 rollout 策略（MVP 闭环使用的默认策略）。
#[derive(Clone, Debug)]
pub struct RandomRolloutPolicy;

impl RandomRolloutPolicy {
    pub const fn new() -> Self {
        Self
    }
}

impl RolloutPolicy for RandomRolloutPolicy {
    fn choose_action(
        &self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, side_idx);
        if actions.is_empty() {
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }
        let idx = rng.gen_index(actions.len());
        actions[idx].clone()
    }

    fn box_clone(&self) -> Box<dyn RolloutPolicy> {
        Box::new(self.clone())
    }
}

/// 学生 policy rollout 的显式降级统计（ADR-511 S0-2；L1-019 不静默）。
///
/// `calls` = choose_action 总调用次数（每次 = 一次 rollout 推演走子）；
/// `fallbacks` = 无法按学生 argmax 产出合法动作而回退首个合法动作的次数。
/// 由 `Arc` 跨线程共享；报告层读取并写入 notes/degradations。
#[derive(Debug, Default)]
pub struct StudentRolloutStats {
    calls: AtomicU64,
    fallbacks: AtomicU64,
    fallback_reasons: Mutex<BTreeMap<String, u64>>,
}

impl StudentRolloutStats {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn calls(&self) -> u64 {
        self.calls.load(Ordering::Relaxed)
    }

    pub fn fallbacks(&self) -> u64 {
        self.fallbacks.load(Ordering::Relaxed)
    }

    pub fn fallback_reasons(&self) -> BTreeMap<String, u64> {
        self.fallback_reasons
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    fn record_call(&self) {
        self.calls.fetch_add(1, Ordering::Relaxed);
    }

    fn record_fallback(&self, reason: &str) {
        self.fallbacks.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut g) = self.fallback_reasons.lock() {
            *g.entry(reason.to_string()).or_insert(0) += 1;
        }
    }
}

/// 学生 policy rollout 策略（ADR-511 S0-2 候选②）：
///
/// ## 当前实际实现效果
/// - **就是部署侧学生的那一次前向**：与 `StudentPolicyAgent` 同口径——同一
///   `policy_net.onnx`、同一 `features_mode` + 曝光快照（`reveal`，与根层
///   `PolicyPrior` 共享同一把锁；observed 时固定为根决策点可见性，rollout 反事实
///   推进不扩曝光、不读隐藏真值），在 `LegalActionGenerator` 的全部合法动作里按
///   61 槽 logits **strict argmax**（并列保留合法动作序）。
/// - 不消费 RNG（确定性；与 `StudentPolicyAgent` 无随机流一致）。
/// - 降级显式计数：无合法动作 / 空 logits / 无有效槽 / 非有限 logits → 回退
///   首个合法动作并记 `StudentRolloutStats`（报告层写 degradation；不静默）。
pub struct StudentPolicyRolloutPolicy {
    client: Arc<dyn PolicyNetClient + Send + Sync>,
    features_mode: ValueNetFeatureMode,
    reveal: Arc<RwLock<[[[bool; 4]; 9]; 2]>>,
    stats: Arc<StudentRolloutStats>,
}

impl StudentPolicyRolloutPolicy {
    pub fn new(
        client: Arc<dyn PolicyNetClient + Send + Sync>,
        features_mode: ValueNetFeatureMode,
        reveal: Arc<RwLock<[[[bool; 4]; 9]; 2]>>,
        stats: Arc<StudentRolloutStats>,
    ) -> Self {
        Self {
            client,
            features_mode,
            reveal,
            stats,
        }
    }

    pub fn stats(&self) -> Arc<StudentRolloutStats> {
        self.stats.clone()
    }
}

impl std::fmt::Debug for StudentPolicyRolloutPolicy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StudentPolicyRolloutPolicy")
            .field("features_mode", &self.features_mode)
            .finish()
    }
}

impl Clone for StudentPolicyRolloutPolicy {
    fn clone(&self) -> Self {
        Self {
            client: self.client.clone(),
            features_mode: self.features_mode,
            reveal: self.reveal.clone(),
            stats: self.stats.clone(),
        }
    }
}

impl RolloutPolicy for StudentPolicyRolloutPolicy {
    fn choose_action(
        &self,
        state: &BattleState,
        side_idx: usize,
        _rng: &mut SimpleRng,
    ) -> BattleAction {
        self.stats.record_call();
        let actions = LegalActionGenerator.generate_actions(state, side_idx);
        if actions.is_empty() {
            self.stats.record_fallback("no_legal_actions");
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }
        let reveals = self
            .reveal
            .read()
            .map(|g| *g)
            .unwrap_or([[[false; 4]; 9]; 2]);
        let features = encode_features_for_side(
            state,
            side_idx,
            self.features_mode,
            StateEncoder::K_TOTAL_DIMENSION,
            None,
            &reveals,
        );
        let logits = self.client.logits(&features);
        if logits.is_empty() {
            self.stats.record_fallback("empty_logits");
            return actions[0].clone();
        }
        let mut best: Option<usize> = None;
        let mut best_logit = f64::NEG_INFINITY;
        let mut saw_in_range_slot = false;
        for (i, action) in actions.iter().enumerate() {
            let Some(slot) = action_slot(action) else {
                continue;
            };
            let slot = slot as usize;
            if slot >= logits.len() {
                continue;
            }
            saw_in_range_slot = true;
            let logit = logits[slot];
            if !logit.is_finite() {
                continue;
            }
            // strict >：并列保留合法动作序靠前者（与 StudentPolicyAgent 同口径）。
            if best.is_none() || logit > best_logit {
                best = Some(i);
                best_logit = logit;
            }
        }
        match best {
            Some(i) => actions[i].clone(),
            None => {
                let reason = if saw_in_range_slot {
                    "non_finite_logits"
                } else {
                    "no_valid_slots"
                };
                self.stats.record_fallback(reason);
                actions[0].clone()
            }
        }
    }

    fn box_clone(&self) -> Box<dyn RolloutPolicy> {
        Box::new(self.clone())
    }
}

/// 启发式 rollout 策略（含长线资源规划增强）。
///
/// 使用完整引擎伤害计算和属性克制感知的换人策略提高 rollout 质量。
///
/// 启发式规则（按优先级）：
/// 1. **击杀优先**：如果某技能能击杀对方当前精灵，使用它
/// 2. **残血换人**：己方当前精灵 HP < 25% 且有健康后备时换人
/// 3. **不利对位换人**：己方当前精灵被对方当前精灵严重克制（≤0.5倍）
///    且后备有更好对位时换人
/// 4. **聚能决策**：能量不足以使用任何攻击技能时聚能
/// 5. **克制优先**：选择期望伤害最高的技能
/// 6. **随机兜底**：以上都不适用时随机选择
#[derive(Clone, Debug)]
pub struct HeuristicRolloutPolicy {
    /// 属性克制解析器函数。
    pub type_resolver: fn(&str, &[String]) -> f64,
    /// HP 低于此比例时考虑残血换人。
    pub switch_threshold: f64,
    /// 己方对对方克制倍率低于此值时考虑不利对位换人。
    pub unfavorable_counter_threshold: f64,
    /// 以此概率随机选择（保证探索性）。
    pub random_probability: f64,
    /// 能量饥饿管理（2026-09-25 补实；Dart 同名 `nStarvation` 仅声明未实现，
    /// 本语义依其文档「对方能量 ≤ 3 时优先用高能耗技能」实现）。
    /// 效果：对手能量 ≤ 3 时，最佳伤害技能选择叠加能耗权重（高能耗 = 高冲击，
    /// 对手无力反打的窗口内值得倾泻）。
    pub enable_energy_starvation: bool,
    /// 状态链预测（2026-09-25 补实；Dart 同名 `nChain` 仅声明未实现，
    /// 本语义依其文档「安全回合优先使用 buff 技能」实现）。
    /// 效果：放宽 buff 技能的出手条件（安全窗口更宽 + 首个 buff 必出，
    /// 后续 buff 仍走 40% 概率避免无意义堆叠）。
    pub enable_status_chain: bool,
    /// 换宠代价评估（Dart `nCost` **已实现**的对应件，数值逐项对齐 Dart `_switchCost`）。
    /// 效果：换人评分扣减节奏损失（对手先手技 +0.15 / 高威力技 +0.1 /
    /// 能量 ≥6 +0.1，clamp ≤0.6）。
    pub enable_switch_cost: bool,
}

impl HeuristicRolloutPolicy {
    pub fn new(type_resolver: fn(&str, &[String]) -> f64) -> Self {
        Self {
            type_resolver,
            switch_threshold: 0.25,
            unfavorable_counter_threshold: 0.5,
            random_probability: 0.1,
            enable_energy_starvation: false,
            enable_status_chain: false,
            enable_switch_cost: false,
        }
    }

    /// 计算精灵对目标的最佳攻击克制倍率。
    ///
    /// 遍历精灵的所有技能，返回最高的属性克制倍率。
    /// 用于判断对位优劣。
    fn best_attack_multiplier(
        &self,
        attacker: &battle_core::models::pet_battle_state::PetBattleState,
        defender: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> f64 {
        let mut best = 0.0;
        for skill in attacker.runtime_skills().iter() {
            if skill.name == "聚能" || skill.is_status() {
                continue;
            }
            let mult = (self.type_resolver)(&skill.r#type, &defender.spec.types);
            if mult > best {
                best = mult;
            }
        }
        best
    }

    /// 查找能击杀对方当前精灵的技能。
    ///
    /// 使用威力 × 克制倍率估算伤害，返回第一个估算伤害 ≥ 对方当前 HP 的技能。
    fn find_kill_action(
        &self,
        actions: &[BattleAction],
        my_pet: &battle_core::models::pet_battle_state::PetBattleState,
        opp_pet: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> Option<BattleAction> {
        for action in actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = my_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.name == "聚能" || skill.is_status() {
                        continue;
                    }
                    // 估算伤害 = 威力 × 克制倍率
                    let type_mult = (self.type_resolver)(&skill.r#type, &opp_pet.spec.types);
                    let estimated_damage = skill.power as f64 * type_mult;
                    if estimated_damage >= opp_pet.current_hp as f64 {
                        return Some(action.clone());
                    }
                }
                _ => {}
            }
        }
        None
    }

    /// 判断是否应该残血换人。
    fn should_switch_low_hp(
        &self,
        my_side: &battle_core::models::battle_state::BattleSide,
    ) -> bool {
        let my_pet = my_side.current_pet();
        let hp_ratio = if my_pet.max_hp > 0 {
            my_pet.current_hp as f64 / my_pet.max_hp as f64
        } else {
            0.0
        };

        if hp_ratio >= self.switch_threshold {
            return false;
        }

        for pet in &my_side.pets {
            if pet.fainted {
                continue;
            }
            if pet.instance_id == my_pet.instance_id {
                continue;
            }
            let pet_ratio = if pet.max_hp > 0 {
                pet.current_hp as f64 / pet.max_hp as f64
            } else {
                0.0
            };
            if pet_ratio > self.switch_threshold {
                return true;
            }
        }
        false
    }

    /// 判断是否应该不利对位换人。
    fn should_switch_unfavorable(
        &self,
        my_side: &battle_core::models::battle_state::BattleSide,
        my_pet: &battle_core::models::pet_battle_state::PetBattleState,
        opp_pet: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> bool {
        // 检查己方当前精灵是否有任何攻击技能克制对方
        let my_best_mult = self.best_attack_multiplier(my_pet, opp_pet);
        if my_best_mult > self.unfavorable_counter_threshold {
            return false;
        }

        // 检查后备是否有更好对位
        for pet in &my_side.pets {
            if pet.fainted {
                continue;
            }
            if pet.instance_id == my_pet.instance_id {
                continue;
            }
            let alt_best_mult = self.best_attack_multiplier(pet, opp_pet);
            if alt_best_mult > 1.0 {
                return true;
            }
        }
        false
    }

    /// 换人节奏损失（Dart `_switchCost` 对应件，数值逐项对齐）。
    ///
    /// 扣分项（累加后 clamp 到 [0, 0.6]）：
    /// - 对手有先手技能（priority > 0）→ +0.15（换人回合可能被先手打击）
    /// - 对手有高威力技能（power ≥ 100）→ +0.1（换人回合可能被重创）
    /// - 对手能量 ≥ 6 → +0.1（高威胁技可放出的概率更高）
    ///
    /// 注：Dart 实现的循环首行 `if (isStatus) continue;` 使其后续
    /// 「状态技能 +0.15」分支为**不可达死代码**；本实现只保留可达项，
    /// 行为与 Dart 实际运行一致（对齐「按实际行为移植」而非按注释）。
    pub fn switch_cost(
        &self,
        opp_pet: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> f64 {
        let mut cost = 0.0f64;
        for skill in opp_pet.runtime_skills().iter() {
            if skill.name == "聚能" || skill.is_status() {
                continue;
            }
            if skill.priority > 0 {
                cost += 0.15;
            }
            if skill.power >= 100 {
                cost += 0.1;
            }
        }
        if opp_pet.energy >= 6 {
            cost += 0.1;
        }
        cost.clamp(0.0, 0.6)
    }

    /// 找到最佳换人目标。
    fn find_best_switch(
        &self,
        actions: &[BattleAction],
        my_side: &battle_core::models::battle_state::BattleSide,
        opp_pet: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> Option<BattleAction> {
        let mut best_switch: Option<BattleAction> = None;
        let mut best_score = -1.0f64;

        for action in actions {
            match action {
                BattleAction::SwitchPet { pet_index, .. } => {
                    if *pet_index >= my_side.pets.len() {
                        continue;
                    }
                    let target_pet = &my_side.pets[*pet_index];
                    if target_pet.fainted {
                        continue;
                    }

                    // 对对方当前精灵的克制倍率
                    let counter_mult = self.best_attack_multiplier(target_pet, opp_pet);
                    // 被对方当前精灵克制的程度（越低越好）
                    let weakness_mult = self.best_attack_multiplier(opp_pet, target_pet);
                    // HP 比例
                    let hp_ratio = if target_pet.max_hp > 0 {
                        target_pet.current_hp as f64 / target_pet.max_hp as f64
                    } else {
                        0.0
                    };

                    // 基础评分：克制优势 - 被克劣势 + HP 因素
                    let mut score = counter_mult * 2.0 - weakness_mult + hp_ratio * 0.5;

                    // 换宠代价评估（A-3，Dart `_switchCost` 数值逐项对齐）
                    if self.enable_switch_cost {
                        score -= self.switch_cost(opp_pet);
                    }

                    if score > best_score {
                        best_score = score;
                        best_switch = Some(action.clone());
                    }
                }
                _ => {}
            }
        }
        best_switch
    }

    /// 判断是否应该聚能（没有足够能量使用任何攻击技能）。
    fn should_gather_energy(
        &self,
        actions: &[BattleAction],
        my_pet: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> bool {
        let has_attack = actions.iter().any(|a| match a {
            BattleAction::UseSkill { skill_index, .. } => {
                let __runtime = my_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                    return false;
                }
                let skill = &__runtime[*skill_index];
                skill.name != "聚能" && !skill.is_status()
            }
            _ => false,
        });
        !has_attack
    }

    /// 找到聚能动作。
    fn find_gather_energy_action(
        &self,
        actions: &[BattleAction],
        my_pet: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> Option<BattleAction> {
        for action in actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = my_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.name == "聚能" {
                        return Some(action.clone());
                    }
                }
                _ => {}
            }
        }
        None
    }

    /// 找到期望伤害最高的攻击技能。
    ///
    /// 能量饥饿管理（[Self::enable_energy_starvation]）：对手能量 ≤ 3 时，
    /// 估算值叠加能耗权重 `×(1 + cost/10)`——对手无力反打的窗口内，
    /// 高能耗（高冲击）技能更值得倾泻（Dart `nStarvation` 文档语义；
    /// Dart 侧该开关仅声明未实现，此处为首次落地）。
    fn find_best_damage_action(
        &self,
        actions: &[BattleAction],
        my_pet: &battle_core::models::pet_battle_state::PetBattleState,
        opp_pet: &battle_core::models::pet_battle_state::PetBattleState,
    ) -> Option<BattleAction> {
        let mut best_action: Option<BattleAction> = None;
        let mut best_score = 0.0f64;
        // 能量饥饿窗口：对手能量 ≤ 3（Dart 文档阈值）
        let starvation_window = self.enable_energy_starvation && opp_pet.energy <= 3;

        for action in actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = my_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.name == "聚能" || skill.is_status() {
                        continue;
                    }

                    // 估算伤害 = 威力 × 克制倍率
                    let type_mult = (self.type_resolver)(&skill.r#type, &opp_pet.spec.types);
                    let mut score = skill.power as f64 * type_mult;
                    if starvation_window {
                        score *= 1.0 + (skill.energy_cost as f64) / 10.0;
                    }
                    if score > best_score {
                        best_score = score;
                        best_action = Some(action.clone());
                    }
                }
                _ => {}
            }
        }
        best_action
    }

    /// 被克制时使用防御技能减伤。
    fn find_defensive_action(
        &self,
        actions: &[BattleAction],
        my_pet: &battle_core::models::pet_battle_state::PetBattleState,
        opp_pet: &battle_core::models::pet_battle_state::PetBattleState,
        rng: &mut SimpleRng,
    ) -> Option<BattleAction> {
        // 检查对方是否克制我方
        let opp_best_mult = self.best_attack_multiplier(opp_pet, my_pet);
        if opp_best_mult < 1.5 {
            return None;
        }

        // 60% 概率使用防御技能
        if rng.next_f64() >= 0.6 {
            return None;
        }

        // 查找防御技能
        for action in actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = my_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.is_defense() {
                        return Some(action.clone());
                    }
                }
                _ => {}
            }
        }
        None
    }

    /// 安全时机使用状态技能强化。
    fn find_status_action(
        &self,
        actions: &[BattleAction],
        my_pet: &battle_core::models::pet_battle_state::PetBattleState,
        opp_pet: &battle_core::models::pet_battle_state::PetBattleState,
        _my_side: &battle_core::models::battle_state::BattleSide,
        rng: &mut SimpleRng,
    ) -> Option<BattleAction> {
        // 检查对方是否不克制我方。
        // 状态链预测（enable_status_chain）：安全窗口放宽至 ≤1.25（原 ≤1.0）
        let safe_max_mult = if self.enable_status_chain { 1.25 } else { 1.0 };
        let opp_best_mult = self.best_attack_multiplier(opp_pet, my_pet);
        if opp_best_mult > safe_max_mult {
            return None;
        }

        // 检查己方 HP 是否健康
        let hp_ratio = if my_pet.max_hp > 0 {
            my_pet.current_hp as f64 / my_pet.max_hp as f64
        } else {
            0.0
        };
        // 状态链预测：HP 门槛放宽至 0.35
        let hp_floor = if self.enable_status_chain { 0.35 } else { 0.5 };
        if hp_ratio < hp_floor {
            return None;
        }

        // 计算 buff 概率：基础 40%；状态链开启且当前无任何正 buff 时必出
        //（链式起手确定性——「优先使用 buff 技能」的落地形态；已有 buff 仍走概率避免堆叠）
        let has_any_positive_buff =
            !my_pet.buffs.is_empty() || !my_pet.permanent_buffs.is_empty();
        let buff_probability = if self.enable_status_chain && !has_any_positive_buff {
            1.0
        } else {
            0.4
        };

        // 查找状态技能
        for action in actions {
            match action {
                BattleAction::UseSkill { skill_index, .. } => {
                    let __runtime = my_pet.runtime_skills();
                    if *skill_index >= __runtime.len() {
                        continue;
                    }
                    let skill = &__runtime[*skill_index];
                    if skill.is_status() && skill.name != "聚能" {
                        if rng.next_f64() < buff_probability {
                            return Some(action.clone());
                        }
                        return None;
                    }
                }
                _ => {}
            }
        }
        None
    }
}

impl RolloutPolicy for HeuristicRolloutPolicy {
    fn choose_action(
        &self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> BattleAction {
        // 以一定概率随机选择（保证 MCTS 的探索性）
        if rng.next_f64() < self.random_probability {
            return RandomRolloutPolicy::new().choose_action(state, side_idx, rng);
        }

        let generator = LegalActionGenerator;
        let actions = generator.generate_actions(state, side_idx);
        if actions.is_empty() {
            return BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            };
        }
        if actions.len() == 1 {
            return actions[0].clone();
        }

        let my_side = &state.sides[side_idx];
        let opp_side_idx = if side_idx == 0 { 1 } else { 0 };
        let opp_side = &state.sides[opp_side_idx];
        let my_pet = my_side.current_pet();
        let opp_pet = opp_side.current_pet();

        // ── 1. 击杀优先 ──
        if let Some(kill_action) = self.find_kill_action(&actions, my_pet, opp_pet) {
            return kill_action;
        }

        // ── 2. 残血换人 ──
        if self.should_switch_low_hp(my_side) {
            if let Some(switch_action) = self.find_best_switch(&actions, my_side, opp_pet) {
                return switch_action;
            }
        }

        // ── 3. 不利对位换人 ──
        if self.should_switch_unfavorable(my_side, my_pet, opp_pet) {
            if let Some(switch_action) = self.find_best_switch(&actions, my_side, opp_pet) {
                return switch_action;
            }
        }

        // ── 4. 聚能决策 ──
        if self.should_gather_energy(&actions, my_pet) {
            if let Some(gather_action) = self.find_gather_energy_action(&actions, my_pet) {
                return gather_action;
            }
        }

        // ── 5. 防御技能决策（被克制时防御） ──
        if let Some(defense_action) = self.find_defensive_action(&actions, my_pet, opp_pet, rng) {
            return defense_action;
        }

        // ── 6. 状态技能决策（安全时强化） ──
        if let Some(status_action) = self.find_status_action(&actions, my_pet, opp_pet, my_side, rng) {
            return status_action;
        }

        // ── 7. 克制优先（最佳伤害） ──
        if let Some(counter_action) = self.find_best_damage_action(&actions, my_pet, opp_pet) {
            return counter_action;
        }

        // ── 8. 随机兜底 ──
        let idx = rng.gen_index(actions.len());
        actions[idx].clone()
    }

    fn box_clone(&self) -> Box<dyn RolloutPolicy> {
        Box::new(self.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_state::{BattleSide, Weather};
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::pet_battle_state::PetBattleState;
    use battle_core::models::phase_context::PhaseContext;
    use std::collections::{HashMap, HashSet};

    fn create_test_state() -> BattleState {
        let pet_spec = BattlePetSpec {
            id: "test_pet".to_string(),
            name: "测试精灵".to_string(),
            types: vec!["normal".to_string()],
            level: 100,
            trait_name: None,
            skills: vec![
                BattleSkillSpec {
                    id: "skill_0".to_string(),
                    name: "聚能".to_string(),
                    power: 0,
                    r#type: "normal".to_string(),
                    category: "status".to_string(),
                    priority: 0,
                    energy_cost: 0,
                    counter_power_preapplied: false,
                    max_hits: None,
                    has_additional_effects: false,
                    transmission: 0,
                    has_burst: false,
                    counter_type: "none".to_string(),
                    is_combo: false,
                    is_interrupt: false,
                    is_charge_skill: false,
                    is_swift: false,
                    is_common: false,
                    qiao_bian_scope: None,
                    self_cooldown: 0,
                    dynamic_neighbors: Default::default(),
                    legendary_exclusive: Default::default(),
                },
                BattleSkillSpec {
                    id: "skill_1".to_string(),
                    name: "撞击".to_string(),
                    power: 40,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    priority: 0,
                    energy_cost: 2,
                    counter_power_preapplied: false,
                    max_hits: None,
                    has_additional_effects: false,
                    transmission: 0,
                    has_burst: false,
                    counter_type: "none".to_string(),
                    is_combo: false,
                    is_interrupt: false,
                    is_charge_skill: false,
                    is_swift: false,
                    is_common: false,
                    qiao_bian_scope: None,
                    self_cooldown: 0,
                    dynamic_neighbors: Default::default(),
                    legendary_exclusive: Default::default(),
                },
            ],
            nature_name: None,
            leader_trait_name: None,
            has_leader_form: false,
            has_branch_evolution: false,
            initial_evolution_index: None,
            natural_moe_cap: 0,
            weight: None,
            stats: Default::default(),
            ..Default::default()
        };

        let pet = PetBattleState {
            spec: pet_spec,
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            energy_cap: 10,
            photosynthesis_hot_turns: 0,
            is_placeholder: false,
            status_effects: vec![],
            fainted: false,
            fainted_turn: None,
            death_round: None,
            faint_accounted: false,
            is_leader_transformed: false,
            is_evolution_transformed: false,
            is_concealed: false,
            is_disguised: false,
            teammate_types: HashSet::new(),
            trait_buffs: HashMap::new(),
            buffs: HashMap::new(),
            permanent_buffs: HashMap::new(),
            permanent_debuffs: HashMap::new(),
            // S5 战斗内等级系新增字段（恶龙的奢望/荒芜之噬）：测试夹具补默认值。
            level_override: None,
            level_down_stacks: 0,
            level_truth: None,
            // ADR-305 字段此前漏补夹具（battle-ai lib 测试在 ADR-338 批前已断）。
            cumulative_energy_spent: 0,
            delayed_gain_energy: 0,
            moe_stacks: 0,
            parameter_source: None,
            freeze_energy_cost_delta_this_turn: 0,
            retains_leader_traits: false,
            evolution_stage_index: None,
            max_evolution_stage_reached: None,
            trait_locked: false,
            extra_skills: vec![],
            permanent_swift_skill_names: Default::default(),
            extra_skills_granted: false,
            skill_slot_order: vec![],
            mechanical_variant_reduction: HashMap::new(),
            skill_cooldowns: HashMap::new(),
            cooldowns_applied_this_turn: HashSet::new(),
            skill_overrides: HashMap::new(),
            triggered_burst_skill_names: HashSet::new(),
            skill_use_counts: HashMap::new(),
            skill_choice_history: HashMap::new(),
            choice_skill_use_count: 0,
            charging_skill_index: None,
            charged_enemy_power_accumulated: None,
            gan_dian_leave_count: 0,
            has_initially_entered: false,
            persistent_power_bonuses: HashMap::new(),
            permanent_skill_replacements: None,
            permanent_skill_name_replacements: Default::default(),
            skill_morphs: None,
            last_morph_skill_name: None,
            released_swift_skill_names: HashSet::new(),
            skill_face_source: Default::default(),
            ji_feng_lian_xi_use_count: 0,
            wing_skill_use_count: 0,
            ever_entered_battle: false,
            transmission_consumed: 0,
            stolen_trait_names: Vec::new(),
            pending_phantom_rider: None,
            sao_gua_stacks: 0,
            qiao_bian_morphs: None,
            carried_skills_override: None,
            healed_this_turn: 0,
            burst_entry_turn: 0,
            next_attack_power_multiplier: None,
            next_attack_power_flat_bonus: None,
            next_attack_extra_burst: false,
            reduction_to_heal_this_turn: false,
            counter_damage_on_hit: None,
            next_attack_cost_delta: None,
            next_skill_cost_delta: None,
            next_turn_energy_recovery_delta: 0,
            pending_energy_recovery_delta_next_turn: 0,
            incoming_damage_multiplier_this_turn: None,
            extra_transmission_this_turn: 0,
            extra_transmission_position: -1,
            pending_switch_out: false,
            pending_an_ke_switch: false,
            pending_switch_out_is_emergency: false,
            stun_clear_eligible_this_turn: false,
            pending_force_switch_opts: None,
            retain_hp_this_turn: false,
            blood_guard_this_turn: false,
            next_skill_no_charge: false,
            pending_no_charge_next_skill: false,
            used_fire_skill_ids: HashSet::new(),
            used_ice_skill_ids: HashSet::new(),
            pending_priority_delta: 0,
            is_off_field: false,
            pending_detached_switch_out: false,
            pending_detached_switch_in: false,
            pending_return_this_turn: false,
            pending_extra_skill_next_turn: None,
            pending_extra_cast_next_turn: false,
            pending_skill_usage_bonus_next_turn: 0,
            switch_lock_turns: 0,
            used_defense_last_turn: false,
            defense_override_next_turn: false,
            resisted_since_last_reset: false,
            first_used_skill_index: None,
            skill_replacements: None,
            pending_skill_replacements: None,
            is_random_pet: false,
            random_pet_source_idx: None,
            random_pets_generated: false,
            immune_statuses: HashSet::new(),
            active_skill_marks: HashSet::new(),
            induction_stacks: Default::default(),
            vacant_morph_slots: Default::default(),
            vacant_qiao_slots: Default::default(),
            swift_guest_skills: Default::default(),
            actual_healing_total: Default::default(),
            charge_starts: Default::default(),
            inflicted_stat_drops: Default::default(),
            reboot_until: Default::default(),
            reboot_last: Default::default(),
        };

        let team_spec = BattleTeamSpec {
            player_id: "player_0".to_string(),
            player_name: "玩家0".to_string(),
            pets: vec![],
            resonance_magic: None,
        };

        let side = BattleSide {
            team_spec,
            pets: vec![pet],
            current_idx: 0,
            lives: 4,
            resonance_uses_left: 0,
            resonance_cooldown: 0,
            pos_mark: None,
            neg_mark: None,
            extra_pos_marks: vec![],
            extra_neg_marks: vec![],
            dragon_mark_applied_turn: None,
            skip_to_end: false,
            devotions: HashMap::new(),
            inherited_damage_reduction: None,
            inherited_switch_in_buff: None,
            inherited_stat_buffs: None,
            inherited_permanent_buffs: None,
            pending_switch_out_reason: None,
            ..Default::default()
        };

        BattleState {
            sides: vec![side.clone(), side],
            total_energy_spent: 0,
            turn: 1,
            natural_round: 1,
            weather: Weather::None,
            weather_turns: 0,
            winner: None,
            home_side_idx: None,
            phase_context: PhaseContext {
                last_transmission_changes: [std::collections::HashSet::new(), std::collections::HashSet::new()],
                predicted_max_incoming_damage: [0, 0],
                in_active_switch_phase: false,
                current_skill_first_idx: None,
                interrupted_skill_index: None,
                last_counter_type: None,
                counter_success_side: None,
                is_extra_burst_execution: false,
                is_extra_swift_release: false,
                is_extra_use_release: false,
                burst_count: 0,
                current_skill_choice: None,
                suppress_logs: false,
                ..Default::default()
            },
            skill_pools: HashMap::new(),
            global_skill_pool: HashMap::new(),
            log: vec![],
            events: vec![],
            event_phases: vec![],
            current_phase: String::new(),
            current_turn_phase: battle_core::models::battle_state::TurnPhase::None,
            turn_resume_step: 0,
            turn_end_loop_iteration: 0,
            turn_end_trigger_count: 0,
            pending_switch: None,
            needs_skill_reselection: false,
            pause_after_resonance: false,
            pending_evolution_direction: None,
            switched_in_this_turn: HashSet::new(),
            pets_triggered_trait_this_turn: HashSet::new(),
            used_attack_skill_this_turn: HashSet::new(),
            used_status_skill_this_turn: HashSet::new(),
            counter_success_side_this_turn: None,
            skill_first_idx_this_turn: None,
            had_priority_decision_this_turn: false,
            speed_duel_pet_ids_this_turn: None,
            speed_duel_speeds_this_turn: None,
            last_turn_counter_success_side: None,
            last_turn_used_attack_skill: HashSet::new(),
            last_turn_used_status_skill: HashSet::new(),
            last_turn_skill_first_idx: None,
            last_turn_had_priority_decision: false,
            last_turn_speed_duel_pet_ids: None,
            last_turn_speed_duel_speeds: None,
            heal_hook_side: None,
            ..Default::default()
        }
    }

    /// 测试 RandomRolloutPolicy 返回合法动作。
    #[test]
    fn test_random_rollout() {
        let state = create_test_state();
        let mut rng = SimpleRng::new();
        let policy = RandomRolloutPolicy::new();
        let action = policy.choose_action(&state, 0, &mut rng);
        // 应返回一个 UseSkill 动作（聚能或撞击）
        match action {
            BattleAction::UseSkill { .. } => {} // OK
            _ => panic!("RandomRolloutPolicy 应返回 UseSkill"),
        }
    }

    /// 测试 HeuristicRolloutPolicy 创建。
    #[test]
    fn test_heuristic_rollout_creation() {
        let policy = HeuristicRolloutPolicy::new(|_atk, _def| 1.0);
        assert!((policy.switch_threshold - 0.25).abs() < 1e-10);
        assert!((policy.random_probability - 0.1).abs() < 1e-10);
    }

    /// 测试 best_attack_multiplier。
    #[test]
    fn test_best_attack_multiplier() {
        let state = create_test_state();
        let my_pet = &state.sides[0].pets[0];
        let opp_pet = &state.sides[1].pets[0];
        let policy = HeuristicRolloutPolicy::new(|_atk, _def| 1.0);
        let mult = policy.best_attack_multiplier(my_pet, opp_pet);
        // 撞击是 normal 对 normal，倍率 1.0
        assert!((mult - 1.0).abs() < 1e-10);
    }

    /// 测试 find_kill_action 找到击杀动作。
    #[test]
    fn test_find_kill_action() {
        let state = create_test_state();
        let my_pet = &state.sides[0].pets[0];
        let opp_pet = &state.sides[1].pets[0];
        let policy = HeuristicRolloutPolicy::new(|_atk, _def| 1.0);

        // 设置对方残血
        let mut weak_opp = opp_pet.clone();
        weak_opp.current_hp = 10;

        let actions = vec![
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 1,
                use_resonance: false,
                skill_choice: None,
            },
        ];

        // 撞击威力 40，克制倍率 1.0，估算伤害 40 > 10 HP，应能击杀
        let kill = policy.find_kill_action(&actions, my_pet, &weak_opp);
        assert!(kill.is_some());
        match kill.unwrap() {
            BattleAction::UseSkill { skill_index, .. } => assert_eq!(skill_index, 1),
            _ => panic!("应返回 UseSkill"),
        }
    }

    struct FixedLogitsClient(Vec<f64>);

    impl PolicyNetClient for FixedLogitsClient {
        fn logits(&self, _features: &[f64]) -> Vec<f64> {
            self.0.clone()
        }
    }

    fn student_rollout_with_logits(
        logits: Vec<f64>,
    ) -> (StudentPolicyRolloutPolicy, Arc<StudentRolloutStats>) {
        let stats = Arc::new(StudentRolloutStats::new());
        let reveal = Arc::new(RwLock::new([[[false; 4]; 9]; 2]));
        let policy = StudentPolicyRolloutPolicy::new(
            Arc::new(FixedLogitsClient(logits)),
            ValueNetFeatureMode::Observed,
            reveal,
            stats.clone(),
        );
        (policy, stats)
    }

    /// 学生 rollout：合法动作内按 61 槽 logits strict argmax（skill 1 slot=6）。
    #[test]
    fn test_student_rollout_argmax_legal_slot() {
        let state = create_test_state();
        let mut rng = SimpleRng::new();
        let mut logits = vec![0.0; 61];
        logits[0] = 1.0; // skill 0 聚能
        logits[6] = 5.0; // skill 1 撞击
        let (policy, stats) = student_rollout_with_logits(logits);
        let action = policy.choose_action(&state, 0, &mut rng);
        match action {
            BattleAction::UseSkill { skill_index, .. } => assert_eq!(skill_index, 1),
            _ => panic!("应返回 UseSkill"),
        }
        assert_eq!(stats.calls(), 1);
        assert_eq!(stats.fallbacks(), 0);
        assert!(stats.fallback_reasons().is_empty());
    }

    /// 学生 rollout：并列时保留合法动作序靠前者（与 StudentPolicyAgent 一致）。
    #[test]
    fn test_student_rollout_tie_keeps_first_legal() {
        let state = create_test_state();
        let mut rng = SimpleRng::new();
        let first_legal = LegalActionGenerator.generate_actions(&state, 0)[0].clone();
        let (policy, _stats) = student_rollout_with_logits(vec![0.0; 61]);
        let action = policy.choose_action(&state, 0, &mut rng);
        assert_eq!(format!("{action:?}"), format!("{first_legal:?}"));
    }

    /// 学生 rollout：空 logits 显式回退首个合法动作并计数（不静默）。
    #[test]
    fn test_student_rollout_empty_logits_fallback_counted() {
        let state = create_test_state();
        let mut rng = SimpleRng::new();
        let first_legal = LegalActionGenerator.generate_actions(&state, 0)[0].clone();
        let (policy, stats) = student_rollout_with_logits(vec![]);
        let action = policy.choose_action(&state, 0, &mut rng);
        assert_eq!(format!("{action:?}"), format!("{first_legal:?}"));
        assert_eq!(stats.calls(), 1);
        assert_eq!(stats.fallbacks(), 1);
        assert_eq!(stats.fallback_reasons().get("empty_logits"), Some(&1));
    }
}
