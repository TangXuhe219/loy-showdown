//! 剧本域地基 S1：goal 词表谓词解释器 + 宏步转移事件（**ADR-466 D2/D3**）。
//!
//! ## 当前实际实现效果
//! - 消费 `GamescriptEvent` 流（离线语料回放与在线对局**同一实现**；本模块无 IO、无全局状态），
//!   按 `gamescript_goal_vocab.json` 各 goal 的 `predicate.complete` 做**翻转检测**：
//!   上回合不满足 → 本事件满足 = `Completed`（宏步完成）；满足 → 不满足 = `Lost`（里程碑失守，允许再次完成）。
//! - 谓词为声明式 JSON（all_of / any_of / 叶条件），求值是 **Kleene 三值**：`True / False / Unknown`。
//!   `Unknown` = 观测缺口（无 HP 行 / 词表类未绑定 / 无在场成员），**禁止猜**——沿组合子传播（L1-019）。
//! - 完成判定只认**效果落账**（效果 stacks 快照 / 天气事件 / 阵亡 / 伤害 / 能量读数），
//!   「动作发出 ≠ 完成」（探针近似 ≠ 引擎行为既有口径）。
//! - **POV 绝对术语**：`executor` = 剧本执行方，`opponent` = 对手方；禁「我/敌」相对词
//!   （相对词会导致执行器推进条件反转——ADR-466 S1 复核坑清单）。
//! - **道具动作不进 A 字母表**（D6-补①）：首领化/愿力类只以 `ResonanceItem` 事件进谓词层
//!   （`<首领化特性效果>` 类 = 该成员用过绑定表 `leader_items` 中的道具，S1 近似，偏差已登记对表）。
//! - `predicate.fail` 本批**不驱动转移**（属 S3 预设 AI 执行器的失效回退），但解释器同路径可判
//!   （`eval_fail`），单测覆盖——防 S3 接线时另写一套。
//!
//! 词表/绑定文件由 `core/data-pipeline/src/bin/gamescript_gen.rs` 加载（本模块只定义反序列化形态）。

use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub type ClusterId = i64;
pub type EffectId = u32;

// ─────────────────────────────────────────────────────────────────────────────
// 词表与绑定（文件形态）
// ─────────────────────────────────────────────────────────────────────────────

/// `assets/seed_data/gamescript_goal_vocab.json`（ADR-466 D3 / ADR-464 D3 共享单源）。
#[derive(Debug, Clone, Deserialize)]
pub struct GoalVocabFile {
    pub vocab_version: String,
    pub goals: Vec<GoalEntry>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GoalEntry {
    pub id: String,
    pub name: String,
    /// 互斥取舍优先级（additive 元数据，goal_layer/v1 `on_conflict = strict_order`）：
    /// 数值越大越优先；缺省 / 旧词表 = 0（等权）。同回合内「低优先目标 Completed 且
    /// 高优先目标 Lost」= 违规 strict_order（`priority(Lost) >= priority(Completed)`
    /// 且不同目标）⇒ 记互斥翻车（`battle_ai::goal_layer::goal_conflict_pairs`）。
    #[serde(default)]
    pub priority: i32,
    /// 目标类型（additive 元数据，ADR-593 D6）：`"achieve"` | `"maintain"` | `"deny"`；
    /// 缺省 / 旧词表 / 未知串 = achieve（见 [`GoalEntry::goal_type_or_default`]）。
    #[serde(default)]
    pub goal_type: String,
    /// 声明式谓词：`{"complete": Cond, "fail": Cond}`（Cond 见模块注释）。
    pub predicate: Value,
    /// Φ/T/A 语义投影（ADR-466 D6：goal↔Φ/T/A 对表 SSOT = 词表 phi 字段）。
    /// 旧版词表无此字段 ⇒ None（显式缺口，禁猜——L1-019）；消费方
    /// （battle-ai 意图层骨架投影）phi 缺失时报错不猜测。
    #[serde(default)]
    pub phi: Option<GoalPhi>,
}

impl GoalEntry {
    /// 解析目标类型；空串 / 未知串按 achieve 容错（不报错，旧词表行为不变）。
    pub fn goal_type_or_default(&self) -> GoalType {
        GoalType::parse(&self.goal_type)
    }
}

/// goal 目标类型（ADR-593 D6 / `team_gamescript/v3` 契约 §2.1）：
/// `achieve` = 达成型（缺省）；`maintain` = 维持型（完成后被清可再次达成，失守可逆）；
/// `deny` = 阻止型（对手条件成立为可逆失守）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum GoalType {
    #[default]
    Achieve,
    Maintain,
    Deny,
}

impl GoalType {
    /// 容错解析：`maintain` / `deny` 精确命中，其余（含空串 / 缺省 / 未知串）一律按 achieve。
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "maintain" => GoalType::Maintain,
            "deny" => GoalType::Deny,
            _ => GoalType::Achieve,
        }
    }
}

/// goal 词条的语义投影（对表 SSOT 字段，ADR-466 D6）：
/// `primitive` = 阶段原语码（"Φ1".."Φ10"），`template` = 模板码（"T1".."T7"），
/// `dominant_bucket` = 主导动作桶码（"A1".."A11"，只作对表登记，不进分桶映射）；
/// `approximation` = 近似投影标记（true = 投影有已知偏差，消费方须透传显式，L1-019）。
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct GoalPhi {
    pub primitive: String,
    pub template: String,
    pub dominant_bucket: String,
    #[serde(default)]
    pub approximation: bool,
}

/// `assets/seed_data/gamescript_effect_bindings.json`：语义类 → 具体 id 的机械绑定表。
/// 词表条目里 `<减益类:能耗提升…>` 的「类」段（`<` 后、`:` 前）为键；**用户删改词表不需要动这里**。
#[derive(Debug, Clone, Deserialize, Default)]
pub struct EffectBindings {
    #[serde(default)]
    pub effect_classes: HashMap<String, Vec<EffectId>>,
    #[serde(default)]
    pub weather_sets: HashMap<String, Vec<u32>>,
    #[serde(default)]
    pub leader_items: Vec<String>,
}

// ─────────────────────────────────────────────────────────────────────────────
// 输入事件（离线折叠 / 在线流式共用）
// ─────────────────────────────────────────────────────────────────────────────

/// 单侧（executor 视角）事件流。集群号两套空间（我方 1..6 / 敌方 401..406 仅为惯例，
/// 判定一律以构造时传入的 members/opponents 集合为准——«1..6=我» 是错假设，ADR-454）。
#[derive(Debug, Clone, PartialEq)]
pub enum GamescriptEvent {
    TurnStart { turn: u32 },
    Cast { actor: ClusterId, skill: u32 },
    SwitchIn { entering: ClusterId },
    /// 效果落账：target 集群身上 effect 的 stacks 快照（after；解析侧由事件流折叠产出）。
    EffectDelta { effect: EffectId, target: ClusterId, stacks_after: i32 },
    WeatherSet { weather_id: u32 },
    /// 道具动作（进化之力/愿力强化等 resonance 族；不进 A 字母表，只走谓词层）。
    ResonanceItem { item: String, member: ClusterId },
    Energy { member: ClusterId, energy_after: i32 },
    /// 伤害行：target_hp_after 为观测到的剩余 HP（**None = 本行无 HP 读数，不等于没死**）。
    Damage { source: ClusterId, target: ClusterId, target_hp_after: Option<i64> },
}

// ─────────────────────────────────────────────────────────────────────────────
// 三值逻辑（Kleene）：Unknown = 观测缺口，禁猜
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Tri {
    True,
    False,
    Unknown(String),
}

impl Tri {
    fn not(self) -> Tri {
        match self {
            Tri::True => Tri::False,
            Tri::False => Tri::True,
            u @ Tri::Unknown(_) => u,
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 解释器
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Holder {
    ExecutorAny,
    ExecutorActor,
    OpponentAny,
    /// 「任意」：不限侧（setup_break 的 effect_removed(对方体系效果, 任意) 用）。
    Any,
}

fn parse_holder(raw: &str) -> Holder {
    // 词表草案含中文 holder；「任意/any」必须精确匹配（opponent_any/executor_any 都含 "any" 子串）。
    let t = raw.trim();
    if t == "任意" || t == "any" {
        Holder::Any
    } else if t.contains("opponent") || t.contains("对手") {
        Holder::OpponentAny
    } else if t.contains("actor") {
        Holder::ExecutorActor
    } else {
        Holder::ExecutorAny
    }
}

/// `<类:详情>` → 类名；纯数字串 → 单 id 语义类（键为原串）。
fn sem_class(raw: &str) -> String {
    let s = raw.trim();
    if let Some(stripped) = s.strip_prefix('<') {
        let s = stripped.split(':').next().unwrap_or(stripped);
        return s.trim_end_matches('>').to_string();
    }
    s.to_string()
}

/// 解析器状态 + 求值上下文（同一结构，省去借用拆分）。Clone 供测试快照（finish 为消费式）。
#[derive(Debug, Clone)]
pub struct GamescriptParser {
    vocab: Vec<GoalEntry>,
    bindings: EffectBindings,
    members: HashSet<ClusterId>,
    opponents: HashSet<ClusterId>,
    // 观测状态
    turn: u32,
    on_field: Option<ClusterId>,
    dead: HashSet<ClusterId>,
    hp_observed: bool,
    stacks: HashMap<(ClusterId, EffectId), i32>,
    ever_positive: HashSet<(ClusterId, EffectId)>,
    weather: Option<u32>,
    energy: HashMap<ClusterId, i32>,
    damage_hits: HashMap<ClusterId, u32>,
    leader_members: HashSet<ClusterId>,
    switched_in_current_turn: bool,
    // 转移检测
    goal_state: HashMap<String, Tri>,
    transitions: Vec<GoalTransition>,
    unverified: HashMap<String, u32>,
    satisfied_goals: HashSet<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GoalTransition {
    pub goal: String,
    pub kind: TransitionKind,
    pub turn: u32,
    /// 归属成员：解析模式 = 完成时刻的在场成员（S1 归属启发式，S2 随挖掘细化）。
    pub actor: Option<ClusterId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransitionKind {
    /// complete 谓词 False→True：宏步完成（效果落账）。
    Completed,
    /// complete 谓词 True→False：里程碑失守（如印记被清/增益被消），可再次完成。
    Lost,
}

#[derive(Debug, Clone, Default)]
pub struct SessionParseResult {
    pub transitions: Vec<GoalTransition>,
    /// 至少完成过一次的 goal。
    pub satisfied_goals: Vec<String>,
    /// 一次都没完成的 goal。
    pub goals_never: Vec<String>,
    /// 「goal|原因」→ 计数（观测缺口，随报告登记；原因来自 Kleene 传播的首个未知分支）。
    pub unverified: HashMap<String, u32>,
    pub hp_observed: bool,
}

impl GamescriptParser {
    /// executor 视角构造：members = 剧本执行方六槽集群，opponents = 对手方集群。
    pub fn new(
        vocab: GoalVocabFile,
        bindings: EffectBindings,
        members: HashSet<ClusterId>,
        opponents: HashSet<ClusterId>,
    ) -> Self {
        let vocab = vocab.goals;
        Self {
            goal_state: vocab.iter().map(|g| (g.id.clone(), Tri::False)).collect(),
            vocab,
            bindings,
            members,
            opponents,
            turn: 0,
            on_field: None,
            dead: HashSet::new(),
            hp_observed: false,
            stacks: HashMap::new(),
            ever_positive: HashSet::new(),
            weather: None,
            energy: HashMap::new(),
            damage_hits: HashMap::new(),
            leader_members: HashSet::new(),
            switched_in_current_turn: false,
            transitions: Vec::new(),
            unverified: HashMap::new(),
            satisfied_goals: HashSet::new(),
        }
    }

    pub fn feed(&mut self, ev: &GamescriptEvent) {
        match ev {
            GamescriptEvent::TurnStart { turn } => {
                self.turn = *turn;
                self.switched_in_current_turn = false;
            }
            GamescriptEvent::Cast { actor, .. } => {
                if self.members.contains(actor) {
                    self.on_field = Some(*actor);
                }
            }
            GamescriptEvent::SwitchIn { entering } => {
                if self.members.contains(entering) {
                    self.on_field = Some(*entering);
                    self.switched_in_current_turn = true;
                }
            }
            GamescriptEvent::EffectDelta { effect, target, stacks_after } => {
                self.stacks.insert((*target, *effect), *stacks_after);
                if *stacks_after > 0 {
                    self.ever_positive.insert((*target, *effect));
                }
            }
            GamescriptEvent::WeatherSet { weather_id } => {
                self.weather = Some(*weather_id);
            }
            GamescriptEvent::ResonanceItem { item, member } => {
                if self.members.contains(member)
                    && self.bindings.leader_items.iter().any(|x| x == item)
                {
                    self.leader_members.insert(*member);
                }
            }
            GamescriptEvent::Energy { member, energy_after } => {
                if self.members.contains(member) {
                    self.energy.insert(*member, *energy_after);
                }
            }
            GamescriptEvent::Damage { source, target, target_hp_after } => {
                if self.members.contains(source) {
                    *self.damage_hits.entry(*source).or_insert(0) += 1;
                }
                if let Some(hp) = target_hp_after {
                    self.hp_observed = true;
                    if *hp <= 0 {
                        self.dead.insert(*target);
                    }
                }
            }
        }
        self.evaluate_goals();
    }

    /// S3 预设 AI 执行器将消费：判某 goal 的 fail 谓词（失效即回退现有 agent，ADR-466 D8）。
    pub fn eval_fail(&self, goal_id: &str) -> Tri {
        let Some(goal) = self.vocab.iter().find(|g| g.id == goal_id) else {
            return Tri::Unknown(format!("词表无此 goal: {goal_id}"));
        };
        let Some(fail) = goal.predicate.get("fail") else {
            return Tri::False;
        };
        self.eval_cond(fail)
    }

    fn evaluate_goals(&mut self) {
        let ids: Vec<String> = self.vocab.iter().map(|g| g.id.clone()).collect();
        for id in ids {
            let Some(goal) = self.vocab.iter().find(|g| g.id == id) else { continue };
            let Some(complete) = goal.predicate.get("complete") else { continue };
            let newv = self.eval_cond(complete);
            let oldv = self.goal_state.get(&id).cloned().unwrap_or(Tri::False);
            match (&oldv, &newv) {
                // False→True 与 Unknown→True 都算完成：初始观测缺口（如「未观测到天气」）
                // 会先把状态推成 Unknown，首个效果落账的翻转是 Unknown→True。
                (Tri::False, Tri::True) | (Tri::Unknown(_), Tri::True) => {
                    self.transitions.push(GoalTransition {
                        goal: id.clone(),
                        kind: TransitionKind::Completed,
                        turn: self.turn,
                        actor: self.on_field,
                    });
                    self.satisfied_goals.insert(id.clone());
                }
                (Tri::True, Tri::False) => {
                    self.transitions.push(GoalTransition {
                        goal: id.clone(),
                        kind: TransitionKind::Lost,
                        turn: self.turn,
                        actor: self.on_field,
                    });
                }
                _ => {}
            }
            if let Tri::Unknown(reason) = &newv {
                *self.unverified.entry(format!("{id}|{reason}")).or_insert(0) += 1;
            }
            self.goal_state.insert(id, newv);
        }
    }

    /// 已产出的 goal 转移只读视图（非破坏；`finish(self)` 是消耗所有权终态口径，
    /// 会话中途的实时消费（RM-AI-031 里程碑证据 → `ScriptConfidenceEvidence`）走这里）。
    pub fn transitions(&self) -> &[GoalTransition] {
        &self.transitions
    }

    pub fn finish(self) -> SessionParseResult {
        let mut satisfied: Vec<String> = self.satisfied_goals.iter().cloned().collect();
        satisfied.sort();
        let mut never: Vec<String> = self
            .vocab
            .iter()
            .map(|g| g.id.clone())
            .filter(|id| !self.satisfied_goals.contains(id))
            .collect();
        never.sort();
        SessionParseResult {
            transitions: self.transitions,
            satisfied_goals: satisfied,
            goals_never: never,
            unverified: self.unverified,
            hp_observed: self.hp_observed,
        }
    }

    // ── 谓词求值 ──────────────────────────────────────────────────────────────

    fn eval_cond(&self, node: &Value) -> Tri {
        if let Some(list) = node.get("all_of").and_then(Value::as_array) {
            let mut unknown: Option<String> = None;
            for c in list {
                match self.eval_cond(c) {
                    Tri::False => return Tri::False,
                    Tri::Unknown(r) => {
                        if unknown.is_none() {
                            unknown = Some(r);
                        }
                    }
                    Tri::True => {}
                }
            }
            return match unknown {
                Some(r) => Tri::Unknown(r),
                None => Tri::True,
            };
        }
        if let Some(list) = node.get("any_of").and_then(Value::as_array) {
            let mut unknown: Option<String> = None;
            for c in list {
                match self.eval_cond(c) {
                    Tri::True => return Tri::True,
                    Tri::Unknown(r) => {
                        if unknown.is_none() {
                            unknown = Some(r);
                        }
                    }
                    Tri::False => {}
                }
            }
            return match unknown {
                Some(r) => Tri::Unknown(r),
                None => Tri::False,
            };
        }
        let Some(kind) = node.get("kind").and_then(Value::as_str) else {
            return Tri::Unknown(format!("谓词节点缺 kind: {node}"));
        };
        match kind {
            "weather_active" => {
                let raw = node.get("weather").and_then(Value::as_str).unwrap_or("");
                self.eval_weather(raw)
            }
            "effect_on" => {
                let raw = node.get("effect").and_then(Value::as_str).unwrap_or("");
                let holder = parse_holder(node.get("holder").and_then(Value::as_str).unwrap_or(""));
                let min_stacks = node.get("min_stacks").and_then(Value::as_i64).unwrap_or(1) as i32;
                self.eval_effect_on(&sem_class(raw), holder, min_stacks)
            }
            "effect_removed" => {
                let raw = node.get("effect").and_then(Value::as_str).unwrap_or("");
                let holder = parse_holder(node.get("holder").and_then(Value::as_str).unwrap_or(""));
                self.eval_effect_removed(&sem_class(raw), holder)
            }
            "actor_on_field" => match self.on_field {
                Some(_) => Tri::True,
                None => Tri::Unknown("从未观测到执行方在场成员".into()),
            },
            "actor_dead" => match self.on_field {
                None => Tri::Unknown("无归属成员可判死活".into()),
                Some(a) => {
                    if !self.hp_observed {
                        Tri::Unknown("无 HP 读数，死活不可判".into())
                    } else if self.dead.contains(&a) {
                        Tri::True
                    } else {
                        Tri::False
                    }
                }
            },
            "opponent_dead_count" => {
                let min = node.get("min").and_then(Value::as_i64).unwrap_or(1) as u32;
                if !self.hp_observed {
                    return Tri::Unknown("无 HP 读数，阵亡数不可判".into());
                }
                let n = self.dead.iter().filter(|c| self.opponents.contains(*c)).count() as u32;
                if n >= min { Tri::True } else { Tri::False }
            }
            "damage_by_actor" => {
                let min_hits = node.get("min_hits").and_then(Value::as_i64).unwrap_or(1) as u32;
                match self.on_field {
                    None => Tri::Unknown("无归属成员可计伤害".into()),
                    Some(a) => {
                        let hits = self.damage_hits.get(&a).copied().unwrap_or(0);
                        if hits >= min_hits { Tri::True } else { Tri::False }
                    }
                }
            }
            "switched_in" => {
                if self.switched_in_current_turn { Tri::True } else { Tri::False }
            }
            "energy_at_least" => {
                // holder 仅 executor_any 一种语义（词表口径）；任意成员的最近能量读数达标即真。
                let min = node.get("min").and_then(Value::as_i64).unwrap_or(0) as i32;
                if self.energy.is_empty() {
                    return Tri::Unknown("无能量读数".into());
                }
                if self.energy.values().any(|&e| e >= min) { Tri::True } else { Tri::False }
            }
            other => Tri::Unknown(format!("未知谓词 kind: {other}")),
        }
    }

    fn eval_weather(&self, raw: &str) -> Tri {
        let class = sem_class(raw);
        match self.weather {
            None => Tri::Unknown("未观测到天气事件".into()),
            Some(w) => {
                // 特殊类：非体系天气（fail 用：场上是别的天气）/ 非对方天气（覆盖近似）。
                if class.starts_with("非体系") {
                    let Some(set) = self.bindings.weather_sets.get("体系天气") else {
                        return Tri::Unknown("绑定表缺天气集: 体系天气".into());
                    };
                    return if set.contains(&w) { Tri::False } else { Tri::True };
                }
                if class.starts_with("非对方") {
                    let Some(set) = self.bindings.weather_sets.get("体系天气") else {
                        return Tri::Unknown("绑定表缺天气集: 体系天气".into());
                    };
                    return if set.contains(&w) { Tri::True } else { Tri::False };
                }
                let Some(set) = self.bindings.weather_sets.get(&class) else {
                    return Tri::Unknown(format!("绑定表缺天气集: {class}"));
                };
                if set.contains(&w) { Tri::True } else { Tri::False }
            }
        }
    }

    fn holder_match(&self, holder: Holder, cluster: ClusterId) -> bool {
        match holder {
            Holder::ExecutorAny => self.members.contains(&cluster),
            Holder::ExecutorActor => self.on_field == Some(cluster),
            Holder::OpponentAny => self.opponents.contains(&cluster),
            Holder::Any => true,
        }
    }

    fn eval_effect_on(&self, class: &str, holder: Holder, min_stacks: i32) -> Tri {
        // 首领化特性效果：无 id 类可绑定（道具不进 A 字母表），路由到道具事件判定。
        if class == "首领化特性效果" {
            return self.eval_leader_trait();
        }
        let Some(ids) = self.bindings.effect_classes.get(class) else {
            return Tri::Unknown(format!("绑定表缺效果类: {class}"));
        };
        if ids.is_empty() {
            return Tri::Unknown(format!("效果类为空（无 id 可判）: {class}"));
        }
        for (&(cluster, effect), &stacks) in &self.stacks {
            if ids.contains(&effect) && self.holder_match(holder, cluster) && stacks >= min_stacks {
                return Tri::True;
            }
        }
        Tri::False
    }

    fn eval_effect_removed(&self, class: &str, holder: Holder) -> Tri {
        let Some(ids) = self.bindings.effect_classes.get(class) else {
            return Tri::Unknown(format!("绑定表缺效果类: {class}"));
        };
        for &(cluster, effect) in &self.ever_positive {
            if ids.contains(&effect)
                && self.holder_match(holder, cluster)
                && self.stacks.get(&(cluster, effect)).copied().unwrap_or(0) <= 0
            {
                return Tri::True;
            }
        }
        Tri::False
    }

    /// `<首领化特性效果>` 类：成员用过绑定表内首领化/愿力道具（S1 道具近似，偏差登记对表）。
    fn eval_leader_trait(&self) -> Tri {
        if self.bindings.leader_items.is_empty() {
            return Tri::Unknown("绑定表缺 leader_items".into());
        }
        if self.leader_members.is_empty() {
            Tri::False
        } else {
            Tri::True
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 测试（合成输入，不跑语料——语料覆盖在 gamescript_gen 的产物侧）
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn vocab_one(id: &str, complete: Value, fail: Value) -> GoalVocabFile {
        GoalVocabFile {
            vocab_version: "test".into(),
            goals: vec![GoalEntry {
                id: id.into(),
                name: id.into(),
                priority: 0,
                goal_type: String::new(),
                predicate: json!({ "complete": complete, "fail": fail }),
                phi: None,
            }],
        }
    }

    fn bindings() -> EffectBindings {
        EffectBindings {
            effect_classes: HashMap::from([
                ("减益类".into(), vec![20640090u32, 20320240]),
                ("状态伤害类".into(), vec![20070010, 20070020]),
                ("增益类".into(), vec![20010010, 20231140]),
                ("体系印记类".into(), vec![20070011]),
                ("对方体系效果".into(), vec![20070011]),
            ]),
            weather_sets: HashMap::from([("体系天气".into(), vec![5u32, 3])]),
            leader_items: vec!["进化之力".into()],
        }
    }

    fn members() -> HashSet<ClusterId> {
        HashSet::from([1, 2, 3])
    }
    fn opponents() -> HashSet<ClusterId> {
        HashSet::from([401, 402, 403])
    }

    #[test]
    fn weather_complete_then_lost() {
        let v = vocab_one(
            "setup_weather",
            json!({"all_of":[{"kind":"weather_active","weather":"<体系天气>"}]}),
            json!({"any_of":[{"kind":"actor_dead"},{"kind":"weather_active","weather":"<非体系天气>"}]}),
        );
        let mut p = GamescriptParser::new(v, bindings(), members(), opponents());
        p.feed(&GamescriptEvent::TurnStart { turn: 1 });
        p.feed(&GamescriptEvent::Cast { actor: 1, skill: 70 });
        p.feed(&GamescriptEvent::WeatherSet { weather_id: 5 });
        p.feed(&GamescriptEvent::TurnStart { turn: 2 });
        p.feed(&GamescriptEvent::WeatherSet { weather_id: 1 }); // 被顶（id1 非体系集）
        let r = p.clone().finish();
        assert_eq!(r.transitions.len(), 2);
        assert_eq!(r.transitions[0].kind, TransitionKind::Completed);
        assert_eq!(r.transitions[0].turn, 1);
        assert_eq!(r.transitions[0].actor, Some(1));
        assert_eq!(r.transitions[1].kind, TransitionKind::Lost);
    }

    #[test]
    fn debuff_on_opponent_completes() {
        let v = vocab_one(
            "setup_debuff",
            json!({"all_of":[{"kind":"effect_on","effect":"<减益类>","holder":"opponent_any","min_stacks":1}]}),
            json!({"any_of":[{"kind":"actor_dead"}]}),
        );
        let mut p = GamescriptParser::new(v, bindings(), members(), opponents());
        p.feed(&GamescriptEvent::EffectDelta { effect: 20640090, target: 401, stacks_after: 2 });
        let r = p.clone().finish();
        assert_eq!(r.transitions.len(), 1);
        assert_eq!(r.transitions[0].goal, "setup_debuff");
        // 效果落我方成员不算
        let mut p2 = GamescriptParser::new(
            vocab_one(
                "setup_debuff",
                json!({"all_of":[{"kind":"effect_on","effect":"<减益类>","holder":"opponent_any","min_stacks":1}]}),
                json!({"any_of":[{"kind":"actor_dead"}]}),
            ),
            bindings(),
            members(),
            opponents(),
        );
        p2.feed(&GamescriptEvent::EffectDelta { effect: 20640090, target: 1, stacks_after: 2 });
        assert!(p2.clone().finish().transitions.is_empty());
    }

    #[test]
    fn unknown_propagates_kleene() {
        // 无天气观测 ⇒ weather 条件 Unknown ⇒ all_of(True, Unknown) = Unknown，不出转移。
        let v = vocab_one(
            "setup_weather",
            json!({"all_of":[{"kind":"actor_on_field"},{"kind":"weather_active","weather":"<体系天气>"}]}),
            json!({"any_of":[{"kind":"actor_dead"}]}),
        );
        let mut p = GamescriptParser::new(v, bindings(), members(), opponents());
        p.feed(&GamescriptEvent::Cast { actor: 2, skill: 70 });
        let r = p.clone().finish();
        assert!(r.transitions.is_empty());
        // unverified 键 = `goal|原因`（覆盖率报告按此聚合）；断言按前缀匹配。
        assert!(r.unverified.keys().any(|k| k.starts_with("setup_weather|")));
    }

    #[test]
    fn dot_stall_and_death_fail() {
        let v = vocab_one(
            "stall",
            json!({"all_of":[{"kind":"effect_on","effect":"<状态伤害类>","holder":"opponent_any","min_stacks":1}]}),
            json!({"any_of":[{"kind":"actor_dead"}]}),
        );
        let mut p = GamescriptParser::new(v, bindings(), members(), opponents());
        p.feed(&GamescriptEvent::Cast { actor: 3, skill: 70 });
        p.feed(&GamescriptEvent::EffectDelta { effect: 20070010, target: 402, stacks_after: 3 });
        // 无 HP 读数时 actor_dead = Unknown（禁猜）；有读数且 >0 = False
        assert_eq!(p.eval_fail("stall"), Tri::Unknown("无 HP 读数，死活不可判".into()));
        p.feed(&GamescriptEvent::Damage { source: 401, target: 3, target_hp_after: Some(120) });
        assert_eq!(p.eval_fail("stall"), Tri::False);
        p.feed(&GamescriptEvent::Damage { source: 401, target: 3, target_hp_after: Some(0) });
        assert_eq!(p.eval_fail("stall"), Tri::True);
        let r = p.clone().finish();
        assert_eq!(r.transitions.len(), 1);
    }

    #[test]
    fn pivot_switch_and_energy() {
        let v = GoalVocabFile {
            vocab_version: "t".into(),
            goals: vec![
                GoalEntry { id: "pivot".into(), name: "p".into(), priority: 0, goal_type: String::new(), predicate: json!({"complete": json!({"all_of":[{"kind":"switched_in"}]}), "fail": json!({"any_of":[{"kind":"actor_dead"}]}) }), phi: None },
                GoalEntry { id: "energy_bank".into(), name: "e".into(), priority: 0, goal_type: String::new(), predicate: json!({"complete": json!({"all_of":[{"kind":"energy_at_least","holder":"executor_any","min":8}]}), "fail": json!({"any_of":[{"kind":"actor_dead"}]}) }), phi: None },
            ],
        };
        let mut p = GamescriptParser::new(v, bindings(), members(), opponents());
        p.feed(&GamescriptEvent::TurnStart { turn: 4 });
        p.feed(&GamescriptEvent::SwitchIn { entering: 2 });
        p.feed(&GamescriptEvent::TurnStart { turn: 5 }); // 换人标志按回合清
        p.feed(&GamescriptEvent::Cast { actor: 2, skill: 70 });
        p.feed(&GamescriptEvent::Energy { member: 2, energy_after: 9 });
        let r = p.clone().finish();
        assert!(r.satisfied_goals.contains(&"pivot".to_string()));
        assert!(r.satisfied_goals.contains(&"energy_bank".to_string()));
        // pivot 只在换入当回合为真 → 下回合 False（Lost 转移），符合「事件型里程碑」语义
        assert!(r.transitions.iter().any(|t| t.goal == "pivot" && t.kind == TransitionKind::Lost));
    }

    #[test]
    fn sweep_and_break_wall_need_hp() {
        let v = GoalVocabFile {
            vocab_version: "t".into(),
            goals: vec![
                GoalEntry { id: "sweep".into(), name: "s".into(), priority: 0, goal_type: String::new(), predicate: json!({"complete": json!({"all_of":[{"kind":"actor_on_field"},{"kind":"damage_by_actor","min_hits":1}]}), "fail": json!({"any_of":[{"kind":"actor_dead"}]}) }), phi: None },
                GoalEntry { id: "break_wall".into(), name: "b".into(), priority: 0, goal_type: String::new(), predicate: json!({"complete": json!({"all_of":[{"kind":"opponent_dead_count","min":1}]}), "fail": json!({"any_of":[{"kind":"actor_dead"}]}) }), phi: None },
            ],
        };
        let mut p = GamescriptParser::new(v, bindings(), members(), opponents());
        p.feed(&GamescriptEvent::Cast { actor: 1, skill: 70 });
        p.feed(&GamescriptEvent::Damage { source: 1, target: 401, target_hp_after: None });
        p.feed(&GamescriptEvent::Damage { source: 1, target: 401, target_hp_after: Some(0) });
        let r = p.clone().finish();
        assert!(r.satisfied_goals.contains(&"sweep".to_string()));
        assert!(r.satisfied_goals.contains(&"break_wall".to_string()));
        assert!(r.hp_observed);
    }

    #[test]
    fn leader_item_via_resonance() {
        let v = vocab_one(
            "setup_leader_trait",
            json!({"all_of":[{"kind":"effect_on","effect":"<首领化特性效果>","holder":"executor_actor","min_stacks":1}]}),
            json!({"any_of":[{"kind":"actor_dead"}]}),
        );
        let mut p = GamescriptParser::new(v, bindings(), members(), opponents());
        p.feed(&GamescriptEvent::Cast { actor: 1, skill: 70 });
        // effect_on 首领化类走道具判定（无 id 类）：本测试直连语义函数
        assert_eq!(p.eval_leader_trait(), Tri::False);
        p.feed(&GamescriptEvent::ResonanceItem { item: "进化之力".into(), member: 1 });
        assert_eq!(p.eval_leader_trait(), Tri::True);
        // 非绑定道具不算
        p.feed(&GamescriptEvent::ResonanceItem { item: "未知道具".into(), member: 2 });
        assert_eq!(p.eval_leader_trait(), Tri::True);
    }

    #[test]
    fn effect_removed_marks_lost() {
        let v = vocab_one(
            "setup_stack",
            json!({"all_of":[{"kind":"effect_on","effect":"<体系印记类>","holder":"opponent_any","min_stacks":1}]}),
            json!({"any_of":[{"kind":"effect_removed","effect":"<体系印记类>","holder":"opponent_any"}]}),
        );
        let mut p = GamescriptParser::new(v, bindings(), members(), opponents());
        p.feed(&GamescriptEvent::EffectDelta { effect: 20070011, target: 401, stacks_after: 2 });
        p.feed(&GamescriptEvent::EffectDelta { effect: 20070011, target: 401, stacks_after: 0 });
        let r = p.clone().finish();
        assert_eq!(r.transitions.len(), 2); // Completed → Lost
        assert_eq!(p.eval_fail("setup_stack"), Tri::True);
    }

    #[test]
    fn phi_projection_deserializes_and_defaults_to_none() {
        // 带 phi：宽.seq 反序列化出 GoalPhi（未知字段忽略是 serde 默认，近似标记透传）。
        let with_phi: GoalVocabFile = serde_json::from_value(json!({
            "vocab_version": "t",
            "goals": [
                {
                    "id": "setup_weather",
                    "name": "铺天气",
                    "predicate": {"complete": {"kind": "weather_active"}, "fail": {"kind": "actor_dead"}},
                    "phi": {"primitive": "Φ7", "template": "T7", "dominant_bucket": "A8", "approximation": false},
                    "version": 1
                },
                {
                    "id": "setup_leader_trait",
                    "name": "首领化开特性",
                    "predicate": {"complete": {"kind": "actor_on_field"}, "fail": {"kind": "actor_dead"}},
                    "phi": {"primitive": "Φ2", "template": "T2", "dominant_bucket": "A4", "approximation": true, "note": "道具不进 A 字母表"},
                    "version": 1
                }
            ]
        }))
        .expect("带 phi 的词表应可反序列化");
        assert_eq!(with_phi.goals.len(), 2);
        let weather = &with_phi.goals[0].phi;
        assert_eq!(
            weather.as_ref().map(|p| (p.primitive.as_str(), p.template.as_str(), p.dominant_bucket.as_str(), p.approximation)),
            Some(("Φ7", "T7", "A8", false))
        );
        let leader = with_phi.goals[1].phi.as_ref().expect("phi 字段存在");
        assert!(leader.approximation, "近似投影标记必须透传（L1-019）");
        // phi 对象里未声明的 note 字段被 serde 宽松忽略（未开 deny_unknown_fields）：
        // 上面的 from_value 未报错本身就是该断言。

        // 缺 phi：serde(default) ⇒ None（显式缺口，禁猜——消费方报错不猜测）。
        let without_phi: GoalVocabFile = serde_json::from_value(json!({
            "vocab_version": "old",
            "goals": [
                {"id": "sweep", "name": "收割进攻", "predicate": {"complete": {"kind": "actor_on_field"}}}
            ]
        }))
        .expect("旧版无 phi 的词表应可反序列化");
        assert!(without_phi.goals[0].phi.is_none(), "缺 phi ⇒ None（显式缺口）");
    }

    #[test]
    fn goal_priority_defaults_to_zero_and_parses_strict_order_values() {
        let v: GoalVocabFile = serde_json::from_value(json!({
            "vocab_version": "t",
            "goals": [
                {"id": "legacy", "name": "l", "predicate": {}},
                {"id": "hi", "name": "h", "priority": 2, "predicate": {}},
                {"id": "lo", "name": "w", "priority": -1, "predicate": {}}
            ]
        }))
        .expect("旧词表缺 priority 必须可解析");
        let got: Vec<i32> = v.goals.iter().map(|g| g.priority).collect();
        assert_eq!(got, vec![0, 2, -1], "缺省=0 等权；显式值原样保留（strict_order 优先级）");
    }

    #[test]
    fn goal_type_defaults_to_achieve_and_tolerates_unknown() {
        let v: GoalVocabFile = serde_json::from_value(json!({
            "vocab_version": "t",
            "goals": [
                {"id": "a", "name": "a", "predicate": {}},
                {"id": "m", "name": "m", "goal_type": "maintain", "predicate": {}},
                {"id": "d", "name": "d", "goal_type": "deny", "predicate": {}},
                {"id": "u", "name": "u", "goal_type": "no_such_type", "predicate": {}}
            ]
        }))
        .expect("缺省/未知 goal_type 不得报错");
        let got: Vec<GoalType> = v.goals.iter().map(|g| g.goal_type_or_default()).collect();
        assert_eq!(
            got,
            vec![
                GoalType::Achieve,
                GoalType::Maintain,
                GoalType::Deny,
                GoalType::Achieve
            ]
        );
    }
}
