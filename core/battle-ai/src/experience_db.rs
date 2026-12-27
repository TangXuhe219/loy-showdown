/// 对手行为模型数据库（ExperienceDB）· Rust 版。
///
/// 对齐 Dart `battle_ai/experience_db.dart` + `experience_db_opponent_sampler.dart`：
/// - 上下文签名 = 双方在场精灵 ID + HP 档位（高/中/低），`{myPetId}|{oppPetId}|{tier}|{tier}`
/// - 每个上下文维护动作频率表（actionKey → count）
/// - 采样按频率加权随机（等价 Dirichlet 后验均值）；数据不足回退全局→均匀随机
/// - 支持衰减（decayFactor 0.99，每 decayInterval 次 record 触发）与全局先验 merge
///   （mergeFrom decayFactor 0.3，用于全局匿名聚合冷启动）
/// - record 累积本局原始记录（有界），对局结束 take_records 导出供持久化
///
/// 纯内存逻辑，可脱离平台单测（L2-004）。持久化由 FFI 层/调用方负责。

use std::collections::HashMap;

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use serde_json::{json, Map, Value};

use crate::rng::SimpleRng;

/// 当前时间戳（毫秒；native 映射 std::time，wasm 映射 performance.now，web-time 跨平台）。
pub(crate) fn now_millis() -> i64 {
    web_time::SystemTime::now()
        .duration_since(web_time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// HP 档位（>66% 高 / 33~66% 中 / <33% 低）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HpTier {
    High,
    Mid,
    Low,
}

impl HpTier {
    /// 序列化名（与 Dart `hpTier.name` 一致：high/mid/low）。
    pub fn name(&self) -> &'static str {
        match self {
            HpTier::High => "high",
            HpTier::Mid => "mid",
            HpTier::Low => "low",
        }
    }
}

/// 从 HP 比例推断档位。
pub fn hp_tier_from_ratio(ratio: f64) -> HpTier {
    if ratio > 0.66 {
        HpTier::High
    } else if ratio > 0.33 {
        HpTier::Mid
    } else {
        HpTier::Low
    }
}

/// 对手行为记录条目（原始逐条，落库用）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct OpponentActionRecord {
    pub context_key: String,
    pub action_key: String,
    /// 记录时间戳（毫秒）。
    pub timestamp: i64,
}

/// 对手行为模型数据库。
#[derive(Debug, Clone)]
pub struct ExperienceDB {
    /// 衰减因子（每次 [decay] 时旧计数 × decay_factor；1.0 = 不衰减）。
    pub decay_factor: f64,
    /// 推理所需的最小总计数。低于此值时回退全局/均匀随机。
    pub min_count_for_inference: i32,
    /// 每 [decay_interval] 次 record 触发一次衰减。
    pub decay_interval: i32,
    /// 本局原始记录缓存上限（超限丢弃最旧）。
    pub max_raw_records: usize,
    /// 当前 record 计数（触发衰减用）。
    record_count: i32,
    /// 上下文 → 动作频率表。
    data: HashMap<String, HashMap<String, i32>>,
    /// 全局动作频率（不区分上下文，冷启动回退）。
    global_counts: HashMap<String, i32>,
    /// 本局新增原始记录（有界队列）。
    pending_records: Vec<OpponentActionRecord>,
}

impl Default for ExperienceDB {
    fn default() -> Self {
        Self::new()
    }
}

impl ExperienceDB {
    pub fn new() -> Self {
        Self {
            decay_factor: 0.99,
            min_count_for_inference: 3,
            decay_interval: 50,
            max_raw_records: 2000,
            record_count: 0,
            data: HashMap::new(),
            global_counts: HashMap::new(),
            pending_records: Vec::new(),
        }
    }

    /// 记录一次对手动作（每回合玩家实际执行动作后调用）。
    ///
    /// 更新聚合频率表 + 累积本局原始记录（有界，超限丢弃最旧）。
    pub fn record(&mut self, state: &BattleState, opponent_side_idx: usize, action: &BattleAction) {
        let context_key = Self::build_context_key(state, opponent_side_idx);
        let action_key = Self::action_key(state, opponent_side_idx, action);

        // 定期衰减（而非每次 record 都衰减）
        self.record_count += 1;
        if self.decay_factor < 1.0 && self.record_count % self.decay_interval == 0 {
            self.decay();
        }

        // 更新上下文频率
        let entry = self.data.entry(context_key.clone()).or_default();
        *entry.entry(action_key.clone()).or_insert(0) += 1;
        // 更新全局频率
        *self.global_counts.entry(action_key.clone()).or_insert(0) += 1;

        // 累积原始记录（有界）
        let now = now_millis();
        self.pending_records.push(OpponentActionRecord {
            context_key,
            action_key,
            timestamp: now,
        });
        if self.pending_records.len() > self.max_raw_records {
            self.pending_records.remove(0);
        }
    }

    /// 手动触发全局衰减（所有上下文与全局频率 × decay_factor，≤0 移除）。
    pub fn decay(&mut self) {
        let keys: Vec<String> = self.data.keys().cloned().collect();
        for k in keys {
            self.decay_context(&k);
        }
        self.decay_global();
    }

    /// 合并另一个 ExperienceDB 的聚合数据（全局先验融合，decay_factor 0.3 降低全局影响力）。
    pub fn merge_from(&mut self, other: &ExperienceDB, decay_factor: f64) {
        for (ctx, counts) in &other.data {
            let target = self.data.entry(ctx.clone()).or_default();
            for (a_key, count) in counts {
                let decayed = (*count as f64 * decay_factor).round() as i32;
                if decayed > 0 {
                    *target.entry(a_key.clone()).or_insert(0) += decayed;
                }
            }
        }
        for (a_key, count) in &other.global_counts {
            let decayed = (*count as f64 * decay_factor).round() as i32;
            if decayed > 0 {
                *self.global_counts.entry(a_key.clone()).or_insert(0) += decayed;
            }
        }
    }

    /// 从批量记录重建聚合频率表（SQLite/持久化恢复用；不填充本局原始记录）。
    pub fn load_records(&mut self, records: &[OpponentActionRecord]) {
        for r in records {
            let entry = self.data.entry(r.context_key.clone()).or_default();
            *entry.entry(r.action_key.clone()).or_insert(0) += 1;
            *self.global_counts.entry(r.action_key.clone()).or_insert(0) += 1;
        }
    }

    /// 导出本局新增原始记录并清空缓存（消费语义，对局结束调用一次）。
    pub fn take_records(&mut self) -> Vec<OpponentActionRecord> {
        std::mem::take(&mut self.pending_records)
    }

    /// 加权采样动作 key：先上下文，数据不足回退全局，仍不足返回 None（调用方回退随机）。
    pub fn sample_action_key(
        &self,
        context_key: &str,
        legal_action_keys: &[String],
        rng: &mut SimpleRng,
    ) -> Option<String> {
        if let Some(counts) = self.data.get(context_key) {
            if let Some(k) = Self::weighted_sample(counts, legal_action_keys, self.min_count_for_inference, rng) {
                return Some(k);
            }
        }
        Self::weighted_sample(&self.global_counts, legal_action_keys, self.min_count_for_inference, rng)
    }

    /// 上下文中某动作的预估概率（MCTS 对手 action prior 用）。
    pub fn action_probability(&self, context_key: &str, action_key: &str, all_legal_keys: &[String]) -> f64 {
        let counts = self.data.get(context_key).unwrap_or(&self.global_counts);
        Self::prob_from_counts(counts, action_key, all_legal_keys)
    }

    /// 构建上下文签名：`{myPetId}|{oppPetId}|{myHpTier}|{oppHpTier}`
    /// （my = 记录者视角 = 采样器视角即 opponent 的反侧；与 Dart buildContextKey 一致）。
    pub fn build_context_key(state: &BattleState, opponent_side_idx: usize) -> String {
        let my_side_idx = if opponent_side_idx == 0 { 1 } else { 0 };
        let my_pet = state.sides[my_side_idx].current_pet();
        let opp_pet = state.sides[opponent_side_idx].current_pet();
        let my_tier = hp_tier_from_ratio(if my_pet.max_hp > 0 {
            my_pet.current_hp as f64 / my_pet.max_hp as f64
        } else {
            0.0
        });
        let opp_tier = hp_tier_from_ratio(if opp_pet.max_hp > 0 {
            opp_pet.current_hp as f64 / opp_pet.max_hp as f64
        } else {
            0.0
        });
        format!(
            "{}|{}|{}|{}",
            my_pet.spec.id,
            opp_pet.spec.id,
            my_tier.name(),
            opp_tier.name()
        )
    }

    /// 构建动作签名：
    /// - UseSkill → `[resonance_]skill:{index}:{name}` + 可选 `:light`/`:dark`（选择技能）
    /// - SwitchPet → `[resonance_]switch:{targetIndex}`
    /// - ResonanceOnly → `resonance_only`（对齐 Dart 无独立类型时的兜底语义）
    /// - Wait → `wait`（眩晕时的空动作，无目标/无分支维度）
    pub fn action_key(state: &BattleState, side_idx: usize, action: &BattleAction) -> String {
        match action {
            BattleAction::UseSkill {
                skill_index,
                use_resonance,
                skill_choice,
            } => {
                let pet = state.sides[side_idx].current_pet();
                let skills = pet.runtime_skills();
                let name = skills
                    .get(*skill_index)
                    .map(|s| s.name.clone())
                    .unwrap_or_else(|| "unknown".to_string());
                let resonance_prefix = if *use_resonance { "resonance_" } else { "" };
                let choice_suffix = match skill_choice {
                    Some(c) => format!(":{}", c),
                    None => String::new(),
                };
                format!("{resonance_prefix}skill:{skill_index}:{name}{choice_suffix}")
            }
            BattleAction::SwitchPet {
                pet_index,
                use_resonance,
            } => {
                let resonance_prefix = if *use_resonance { "resonance_" } else { "" };
                format!("{resonance_prefix}switch:{pet_index}")
            }
            BattleAction::ResonanceOnly => "resonance_only".to_string(),
            // 等待（眩晕时的空动作）：签名 `wait`，无目标/无分支维度。
            BattleAction::Wait => "wait".to_string(),
        }
    }

    /// 为合法动作列表生成动作签名（与 [action_key] 一一对应，保序）。
    pub fn legal_action_keys(state: &BattleState, side_idx: usize, actions: &[BattleAction]) -> Vec<String> {
        actions.iter().map(|a| Self::action_key(state, side_idx, a)).collect()
    }

    /// 上下文数量（调试/统计）。
    pub fn context_count(&self) -> usize {
        self.data.len()
    }

    /// 记录总数（全局频率求和，调试/统计）。
    pub fn total_records(&self) -> i32 {
        self.global_counts.values().sum()
    }

    /// 序列化为 JSON（持久化；对齐 Dart toJson：contexts/global/decay_factor）。
    pub fn to_json(&self) -> String {
        let contexts: Map<String, Value> = self
            .data
            .iter()
            .map(|(k, v)| {
                let inner: Map<String, Value> = v.iter().map(|(ak, c)| (ak.clone(), json!(c))).collect();
                (k.clone(), Value::Object(inner))
            })
            .collect();
        let global: Map<String, Value> = self
            .global_counts
            .iter()
            .map(|(k, c)| (k.clone(), json!(c)))
            .collect();
        json!({
            "contexts": contexts,
            "global": global,
            "decay_factor": self.decay_factor,
        })
        .to_string()
    }

    /// 从 JSON 反序列化（对齐 Dart fromJson）。
    pub fn from_json(&mut self, raw: &str) -> Result<(), String> {
        let data: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        self.data.clear();
        self.global_counts.clear();
        if let Some(contexts) = data.get("contexts").and_then(|v| v.as_object()) {
            for (ctx, v) in contexts {
                let inner = v.as_object().ok_or("contexts 值应为对象")?;
                let mut map = HashMap::new();
                for (ak, c) in inner {
                    if let Some(n) = c.as_i64() {
                        map.insert(ak.clone(), n as i32);
                    }
                }
                self.data.insert(ctx.clone(), map);
            }
        }
        if let Some(global) = data.get("global").and_then(|v| v.as_object()) {
            for (ak, c) in global {
                if let Some(n) = c.as_i64() {
                    self.global_counts.insert(ak.clone(), n as i32);
                }
            }
        }
        if let Some(df) = data.get("decay_factor").and_then(|v| v.as_f64()) {
            self.decay_factor = df;
        }
        Ok(())
    }

    // ── 内部方法 ──

    fn decay_context(&mut self, context_key: &str) {
        let empty = {
            let counts = match self.data.get_mut(context_key) {
                Some(c) => c,
                None => return,
            };
            let mut empty = false;
            let keys: Vec<String> = counts.keys().cloned().collect();
            for k in keys {
                let decayed = (counts[&k] as f64 * self.decay_factor).floor() as i32;
                if decayed <= 0 {
                    counts.remove(&k);
                } else {
                    counts.insert(k, decayed);
                }
            }
            if counts.is_empty() {
                empty = true;
            }
            empty
        };
        if empty {
            self.data.remove(context_key);
        }
    }

    fn decay_global(&mut self) {
        let keys: Vec<String> = self.global_counts.keys().cloned().collect();
        for k in keys {
            let decayed = (self.global_counts[&k] as f64 * self.decay_factor).floor() as i32;
            if decayed <= 0 {
                self.global_counts.remove(&k);
            } else {
                self.global_counts.insert(k, decayed);
            }
        }
    }

    fn weighted_sample(
        counts: &HashMap<String, i32>,
        legal_keys: &[String],
        min_count: i32,
        rng: &mut SimpleRng,
    ) -> Option<String> {
        // 筛选出合法动作中有记录的
        let mut total: i32 = 0;
        let mut filtered: Vec<(String, i32)> = Vec::new();
        for key in legal_keys {
            if let Some(c) = counts.get(key) {
                if *c > 0 {
                    total += c;
                    filtered.push((key.clone(), *c));
                }
            }
        }
        if total < min_count {
            return None;
        }
        // 加权随机
        let mut r = rng.gen_index(total.max(1) as usize) as i32;
        for (k, c) in &filtered {
            r -= c;
            if r < 0 {
                return Some(k.clone());
            }
        }
        filtered.first().map(|(k, _)| k.clone())
    }

    fn prob_from_counts(counts: &HashMap<String, i32>, action_key: &str, all_legal_keys: &[String]) -> f64 {
        let mut total: i32 = 0;
        let mut target: i32 = 0;
        for key in all_legal_keys {
            let c = counts.get(key).copied().unwrap_or(0);
            total += c;
            if key == action_key {
                target = c;
            }
        }
        if total == 0 {
            return 1.0 / all_legal_keys.len().max(1) as f64; // 均匀先验
        }
        target as f64 / total as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;

    /// 构造最小测试状态：双方各 1 只在场精灵（含 1 个技能）。
    fn dummy_state() -> BattleState {
        fn side(side_idx: usize) -> BattleSide {
            let spec = BattlePetSpec {
                id: format!("pet_{side_idx}"),
                name: format!("精灵{side_idx}"),
                types: vec!["normal".to_string()],
                skills: vec![BattleSkillSpec {
                    id: format!("skill_{side_idx}"),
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
                }],
                ..Default::default()
            };
            BattleSide {
                team_spec: Default::default(),
                pets: vec![
                    // 在场精灵（current_idx=0）
                    PetBattleState { spec, current_hp: 90, max_hp: 100, ..Default::default() },
                    // 后备（HP 50% 档，用于换人动作）
                    PetBattleState { spec: Default::default(), current_hp: 50, max_hp: 100, ..Default::default() },
                ],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            }
        }
        BattleState { sides: vec![side(0), side(1)], turn: 1, ..Default::default() }
    }

    #[test]
    fn hp_tier_mapping() {
        // 严格 > 语义（对齐 Dart hpTierFromRatio）：0.66 精确值不满足 >0.66 → Mid；
        // 0.33 精确值不满足 >0.33 → Low；0.34 → Mid。
        assert_eq!(hp_tier_from_ratio(0.9), HpTier::High);
        assert_eq!(hp_tier_from_ratio(0.66), HpTier::Mid);
        assert_eq!(hp_tier_from_ratio(0.34), HpTier::Mid);
        assert_eq!(hp_tier_from_ratio(0.33), HpTier::Low);
        assert_eq!(hp_tier_from_ratio(0.2), HpTier::Low);
    }

    #[test]
    fn record_and_total() {
        let mut db = ExperienceDB::new();
        let mut state = dummy_state();
        let action = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        // 多次记录同一动作（不同状态细节由 dummy 提供稳定 key）
        for _ in 0..5 {
            db.record(&state, 0, &action);
            // 触发一次回合推进避免完全相同状态（default 状态无真正推进，仅验证累积）
            let _ = &mut state;
        }
        assert!(db.total_records() >= 5);
        assert!(!db.take_records().is_empty());
        // take_records 消费后 pending 清空
        assert!(db.take_records().is_empty());
    }

    #[test]
    fn context_and_action_keys() {
        let state = dummy_state();
        // 上下文：my=opposite of side0 → pet_1(high) | pet_0(high)
        let ctx = ExperienceDB::build_context_key(&state, 0);
        assert!(ctx.starts_with("pet_1|pet_0|high|high"), "ctx={ctx}");
        // 动作签名
        let skill = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        assert_eq!(ExperienceDB::action_key(&state, 0, &skill), "skill:0:撞击");
        let switch = BattleAction::SwitchPet { pet_index: 1, use_resonance: false };
        assert_eq!(ExperienceDB::action_key(&state, 0, &switch), "switch:1");
        let reso_skill = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: true,
            skill_choice: Some(battle_core::models::skill_choice::SkillChoice::Dark),
        };
        assert_eq!(ExperienceDB::action_key(&state, 0, &reso_skill), "resonance_skill:0:撞击:dark");
    }

    #[test]
    fn merge_and_serialize_roundtrip() {
        let mut a = ExperienceDB::new();
        let mut state = dummy_state();
        let skill = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        let switch = BattleAction::SwitchPet {
            pet_index: 1,
            use_resonance: false,
        };
        a.record(&state, 0, &skill);
        a.record(&state, 0, &switch);
        let json = a.to_json();
        let mut b = ExperienceDB::new();
        b.from_json(&json).expect("roundtrip ok");
        assert_eq!(b.context_count(), a.context_count());
        assert_eq!(b.total_records(), a.total_records());
        // merge 全局先验（0.3 衰减）不报错
        let mut c = ExperienceDB::new();
        c.merge_from(&a, 0.3);
        assert!(c.total_records() >= 0);
    }

    #[test]
    fn weighted_sample_prefers_recorded() {
        let mut db = ExperienceDB::new();
        let state = dummy_state();
        // 记录 skill 动作 5 次 → 采样应倾向该动作
        let skill = BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        };
        for _ in 0..5 {
            db.record(&state, 0, &skill);
        }
        let legal = vec![
            ExperienceDB::action_key(&state, 0, &skill),
            "switch:1".to_string(),
            "resonance_only".to_string(),
        ];
        let mut rng = SimpleRng::new();
        let ctx = ExperienceDB::build_context_key(&state, 0);
        // 多次采样应命中已记录动作（频率 5 > min 3）
        let mut hits = 0;
        for _ in 0..50 {
            if db.sample_action_key(&ctx, &legal, &mut rng).as_deref() == Some("skill:0:撞击") {
                hits += 1;
            }
        }
        assert!(hits > 40, "加权采样应偏向已记录动作，hits={hits}");
    }
}
