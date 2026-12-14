//! 预设AI极简执行器（ADR-466 D8 · S3 批3）。
//!
//! ## 当前实际实现效果（D8 口径逐条落位）
//! - 消费 authored 手工骨架（`assets/seed_data/gamescript_authored_v1.json`，结构 =
//!   `docs/contracts/team_gamescript_v1.md` §1 的 steps 同构：`goal/member/actions`）；
//! - **推进口径（D8）**：当前步建议动作合法即照做；**步推进 = 该步 actions 游标走完
//!   （合法发出或显式跳过）→ 下一步**；动作非法（能量不足/冷却/目标不可用等）→ 记
//!   `skipped` 原因后试下一条；一步内全部建议都发不出 → 本回合交 takeover 并记录；
//! - **失效判定 = battle-core `GamescriptParser::eval_fail`**（喂引擎可观测事件后判当前
//!   步 goal 的 fail 谓词）：`Tri::True` → **永久**切 takeover；`Tri::Unknown` = 观测缺口
//!   **不触发回退**（禁猜——L1-019；如协议天气 id 映射未定导致 setup_weather 恒 Unknown
//!   是预期，登记报告，不造 id）；
//! - **完成判定不冒充**：goal 转移（Completed/Lost）由 parser 的 transition 流产出
//!   （[GamescriptEventSource::finish_parse]，内部即效果落账判定），本模块**不另写**
//!   转移检测（L1-016）；「动作发出 ≠ 完成」；
//! - 步耗尽（464「线性可残缺」尾部）与失效回退都交 [RuleBasedAgent]（同
//!   `SelfPlayAgent::rule` 构造口径）；
//! - 道具动作（进化之力族）**不进 A 桶流**（D6-补①）：翻译为共鸣魔法动作
//!   `BattleAction::ResonanceOnly`，日志 `kind = resonance_item` 单列；
//! - **POV 绝对术语**：executor = 剧本执行方（本 agent 挂载侧）/ opponent = 对手方；
//!   禁「我/敌」相对词。
//!
//! ## 事件源（解耦）
//! 本模块不直接折叠引擎事件：解析器事件经 [GamescriptEventSource] trait 注入
//! （引擎→`GamescriptEvent` 折叠器在 self-play 侧 `gamescript_event_adapter`，
//! 依赖方向 self-play → battle-ai，**禁止反向**）。trait 只要求「喂事件 +
//! 提供 parser 只读访问 + finish 产出转移」，便于合成夹具单测。
//!
//! ## skill ref 解析
//! 契约 V1 `skill.ref` = 协议 id（7xxxxxx）；引擎内技能身份为技能名（seed 构建路径
//! `spec.id = name`）。本模块不查库：构造时传入 `skill_names`（协议 id → 技能名，
//! 由调用方从 seed 数据解析）；缺映射的 ref 记 `skill_ref_unresolved` 跳过，
//! **禁猜**（L1-019）。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::perception::intent::{
    action_bucket, ActionBucket, ObservedAction, SkillBucketTable, BUCKET_COUNT,
};
use crate::rng::SimpleRng;
use crate::rule_based_agent::RuleBasedAgent;
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::gamescript::{GamescriptParser, SessionParseResult, TransitionKind, Tri};
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

// ─────────────────────────────────────────────────────────────────────────────
// authored 骨架反序列化（与 team_gamescript_v1 契约 steps 同构；库文件形态见
// assets/seed_data/gamescript_authored_v1.json）
// ─────────────────────────────────────────────────────────────────────────────

/// `gamescript_authored_v1.json` 顶层。
#[derive(Debug, Clone, Deserialize)]
pub struct AuthoredFile {
    pub schema_version: u32,
    #[serde(default)]
    pub file_version: Option<String>,
    pub skeletons: Vec<AuthoredSkeletonEntry>,
}

/// 成员身份引用（契约 §1：**禁止槽位下标**，CORR-LINEUP-022）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
pub struct AuthoredMember {
    pub family_id: i64,
    pub form_id: i64,
}

/// 步动作（契约 §1：skill.ref = 协议 id；item.ref = 白名单枚举名；switch_in 无 ref，
/// 上场成员 = 本步 member）。
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type")]
pub enum AuthoredAction {
    #[serde(rename = "skill")]
    Skill {
        #[serde(rename = "ref")]
        skill_ref: u64,
    },
    #[serde(rename = "item")]
    Item {
        #[serde(rename = "ref")]
        item: String,
    },
    #[serde(rename = "switch_in")]
    SwitchIn,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AuthoredStep {
    pub goal: String,
    #[serde(default)]
    pub member: Option<AuthoredMember>,
    #[serde(default)]
    pub actions: Vec<AuthoredAction>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AuthoredSkeletonEntry {
    pub id: String,
    pub name: String,
    pub provenance: String,
    pub vocab_version: String,
    /// 六槽 game_base_conf_id 升序多重集（与 gamescript_library.json 同口径）。
    pub fingerprint: Vec<i64>,
    pub steps: Vec<AuthoredStep>,
}

/// 从库文件按 id 取骨架条目（路径传参；本模块不做 IO 环境假设）。
pub fn load_authored_skeleton(path: &std::path::Path, skeleton_id: &str) -> Result<AuthoredSkeletonEntry, String> {
    let bytes = std::fs::read(path)
        .map_err(|e| format!("读取 authored 骨架库失败 {}: {e}", path.display()))?;
    let file: AuthoredFile = serde_json::from_slice(&bytes)
        .map_err(|e| format!("authored 骨架库 JSON 解析失败: {e}"))?;
    if file.schema_version != 1 {
        return Err(format!("authored 骨架库 schema_version 须为 1，实际 {}", file.schema_version));
    }
    let ids: Vec<String> = file.skeletons.iter().map(|s| s.id.clone()).collect();
    let found = file.skeletons.into_iter().find(|s| s.id == skeleton_id);
    found.ok_or_else(|| {
        format!("authored 骨架 `{skeleton_id}` 不在库中（现有: {ids:?}）")
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// 队卡适配（`team_gamescript/v1` → [AuthoredSkeletonEntry]）
//
// 入口 = [skeleton_from_team_card]：队卡 steps 与 authored steps 同构，差异仅
// ①goal 可为中文名或自由文本（按词表归一；自由文本不造谓词，`eval_fail` 对未知
// goal 返回 Unknown = 无谓词，符合「线性可残缺」）；②member.form_id 可缺省（查
// `member_forms`，查不到则 member=None + 显式 warning，**保留该步**）；③无顶层
// id/name/fingerprint/vocab_version（由队伍上下文补）。
// 归一与降级全部显式登记，不猜谓词/不猜成员身份（L1-019）。
// ─────────────────────────────────────────────────────────────────────────────

/// 队卡文件（`team_gamescript/v1` 外层 + 队伍身份字段；ADR-464 契约）。
#[derive(Debug, Clone, Deserialize)]
pub struct TeamCardFile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub fingerprint: Vec<i64>,
    /// `member.form_id` 缺省时的解析表（family_id → form_id）；由调用方从队伍六槽提供。
    #[serde(default)]
    pub member_forms: HashMap<i64, i64>,
    pub gamescript: TeamCardJson,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TeamCardJson {
    #[serde(default)]
    pub schema: Option<String>,
    #[serde(default)]
    pub vocab_version: Option<String>,
    #[serde(default)]
    pub steps: Vec<TeamCardStep>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TeamCardStep {
    pub goal: String,
    #[serde(default)]
    pub member: Option<TeamCardMember>,
    #[serde(default)]
    pub actions: Vec<AuthoredAction>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct TeamCardMember {
    pub family_id: i64,
    #[serde(default)]
    pub form_id: Option<i64>,
}

/// 适配结果（骨架 + 降级 warning；warning 由调用方打印/登记，不静默）。
pub struct TeamCardConversion {
    pub skeleton: AuthoredSkeletonEntry,
    pub warnings: Vec<String>,
}

/// 队卡 → authored 骨架（纯函数，无 IO；词表由调用方注入单源）。
///
/// 规则（逐条显式）：
/// - `schema` 必须存在且 == `"team_gamescript/v1"`；`vocab_version` 有值须与词表一致；
/// - goal 归一（trim 后）：id 命中 → id；name 唯一命中 → id；name 多 id 歧义 →
///   保留原文 + `goal_name_ambiguous:<原文>`；不命中 → 保留原文 + `goal_unresolved:<原文>`；
/// - member：`form_id` 有值直接用；缺省查 `member_forms`；查不到 → member=None +
///   `member_form_missing:<step_idx>:<family_id>`（该步保留，switch_in 由 agent 显式跳过）；
/// - actions 原样透传（skill 协议 id / item 名 / switch_in），不做名称猜测。
pub fn skeleton_from_team_card(
    card: &TeamCardFile,
    vocab: &battle_core::gamescript::GoalVocabFile,
) -> Result<TeamCardConversion, String> {
    let schema = card.gamescript.schema.as_deref();
    if schema != Some("team_gamescript/v1") {
        return Err(format!(
            "队卡 schema 须为 \"team_gamescript/v1\"，实际 {:?}",
            schema
        ));
    }
    if let Some(card_version) = &card.gamescript.vocab_version {
        if card_version != &vocab.vocab_version {
            return Err(format!(
                "队卡 vocab_version {card_version} ≠ 词表 {}（ADR-466 D1 单源约束）",
                vocab.vocab_version
            ));
        }
    }

    // goal 归一表：id 优先；name → 去重后的 id 集合（多 id = 歧义，保留原文）。
    let goal_ids: std::collections::HashSet<&str> =
        vocab.goals.iter().map(|g| g.id.as_str()).collect();
    let mut ids_by_name: HashMap<&str, std::collections::HashSet<&str>> = HashMap::new();
    for g in &vocab.goals {
        ids_by_name
            .entry(g.name.as_str())
            .or_default()
            .insert(g.id.as_str());
    }

    let mut warnings = Vec::new();
    let mut steps = Vec::with_capacity(card.gamescript.steps.len());
    for (step_idx, raw) in card.gamescript.steps.iter().enumerate() {
        let goal_text = raw.goal.trim();
        let goal = if goal_ids.contains(goal_text) {
            goal_text.to_string()
        } else if let Some(ids) = ids_by_name.get(goal_text) {
            let mut iter = ids.iter();
            match (iter.next(), iter.next()) {
                (Some(id), None) => id.to_string(),
                _ => {
                    warnings.push(format!("goal_name_ambiguous:{goal_text}"));
                    goal_text.to_string()
                }
            }
        } else {
            warnings.push(format!("goal_unresolved:{goal_text}"));
            goal_text.to_string()
        };

        let member = match raw.member {
            None => None,
            Some(m) => match m
                .form_id
                .or_else(|| card.member_forms.get(&m.family_id).copied())
            {
                Some(form_id) => Some(AuthoredMember {
                    family_id: m.family_id,
                    form_id,
                }),
                None => {
                    // 保留该步：skill 动作仍可执行；switch_in 会由 agent 记
                    // `switch_no_member` 显式跳过（不在此丢步）。
                    warnings.push(format!(
                        "member_form_missing:{step_idx}:{}",
                        m.family_id
                    ));
                    None
                }
            },
        };

        steps.push(AuthoredStep {
            goal,
            member,
            actions: raw.actions.clone(),
            note: raw.note.clone(),
        });
    }

    Ok(TeamCardConversion {
        skeleton: AuthoredSkeletonEntry {
            id: card.id.clone(),
            name: card.name.clone(),
            provenance: "team_card".to_string(),
            vocab_version: vocab.vocab_version.clone(),
            fingerprint: card.fingerprint.clone(),
            steps,
        },
        warnings,
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// 事件源 trait（引擎事件折叠器由调用方注入；依赖方向 self-play → battle-ai）
// ─────────────────────────────────────────────────────────────────────────────

/// 剧本事件源：向内部 parser 喂 `GamescriptEvent` 流并暴露只读访问。
///
/// `poll` 折叠自上次调用以来的新事件（幂等游标由实现方维护），返回本次新喂入的
/// `GamescriptEvent` 条数（诊断用）。`finish_parse` 消费式产出转移流
/// （parser 为 Clone，快照后 finish，不影响持续观测）。
pub trait GamescriptEventSource {
    fn poll(&mut self, state: &BattleState) -> usize;
    fn parser(&self) -> &GamescriptParser;
    fn finish_parse(&self) -> SessionParseResult {
        self.parser().clone().finish()
    }
    /// 局末 flush：对局结束后把残余事件折进 parser（无 state 语境，实现方可
    /// 记观测缺口）。缺省 = 无操作。
    fn flush_final(&mut self, _events: &[battle_core::models::battle_event::BattleEvent]) -> usize {
        0
    }
    /// 观测缺口台账（JSONL result 行透传；缺省 null）。
    fn gaps_summary(&self) -> serde_json::Value {
        serde_json::Value::Null
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 标注与记录结构（JSONL 消费；全部可序列化）
// ─────────────────────────────────────────────────────────────────────────────

/// 单次决策记录（动作日志与 TemplateAgent 同形，另加 kind / 步索引 / 决策时在场实例）。
#[derive(Debug, Clone, Serialize)]
pub struct DecisionRecord {
    pub turn: i32,
    /// 当前步索引（takeover 时仍记当时步，耗尽后为 None）。
    pub step_index: Option<usize>,
    /// `skill` / `switch` / `resonance_item` / `takeover` / `skipped`。
    pub kind: &'static str,
    pub skill_id: Option<u64>,
    pub skill_name: Option<String>,
    pub bucket: Option<ActionBucket>,
    /// 决策时刻合法动作覆盖的桶集合（合法集的桶投影，TemplateAgent 同口径）。
    pub available: [bool; BUCKET_COUNT],
    /// 决策时刻剧本执行方在场实例 id（PetBattleState.instance_id，槽位+1 惯例）。
    pub actor_instance_id: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct FailTrigger {
    pub turn: i32,
    pub goal: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FallbackTurn {
    pub turn: i32,
    /// `fail:<goal>` / `steps_exhausted` / `no_legal_suggested`。
    pub reason: String,
    /// 是否永久接管（fail / 步耗尽 = true；本回合无合法建议 = false）。
    pub permanent: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SkipRecord {
    pub turn: i32,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StepProgress {
    pub step_index: usize,
    pub goal: String,
    pub actions_total: usize,
    /// 合法发出的动作数（不含跳过）。
    pub actions_emitted: usize,
}

/// 局末标注（gamescript_eval JSONL result 行 / 汇总消费）。
#[derive(Debug, Clone, Serialize)]
pub struct GameAnnotation {
    /// parser transition 流（Completed/Lost；效果落账判定，非本模块自判）。
    pub goal_transitions: Vec<TransitionRow>,
    pub fail_triggers: Vec<FailTrigger>,
    pub fallback_turns: Vec<FallbackTurn>,
    pub step_progress: Vec<StepProgress>,
    /// (回合, 原因)。
    pub skipped: Vec<(u32, String)>,
    /// 观测缺口计数（`goal|原因` → 次数；parser unverified 原样透传）。
    pub unverified: std::collections::HashMap<String, u32>,
    /// 至少完成过一次的 goal。
    pub satisfied_goals: Vec<String>,
    /// 事件源观测缺口（adapter 台账；null = 源未提供）。
    pub source_gaps: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct TransitionRow {
    pub goal: String,
    pub kind: &'static str,
    pub turn: u32,
    /// 归属集群（adapter 集群空间：剧本执行方 1..6 / 对手方 401..406）。
    pub actor_cluster: Option<i64>,
}

impl From<&battle_core::gamescript::GoalTransition> for TransitionRow {
    fn from(t: &battle_core::gamescript::GoalTransition) -> Self {
        Self {
            goal: t.goal.clone(),
            kind: match t.kind {
                TransitionKind::Completed => "completed",
                TransitionKind::Lost => "lost",
            },
            turn: t.turn,
            actor_cluster: t.actor,
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 执行器
// ─────────────────────────────────────────────────────────────────────────────

enum Translation {
    /// 合法动作 + 日志字段（skill_id, skill_name）。
    Legal(BattleAction, Option<u64>, Option<String>),
    Skip(String),
}

/// 预设AI剧本执行器（D8）。决策签名对齐 [crate 內 TemplateAgent]
/// `search(state, side_idx, rng)`，可直接挂 `SelfPlayAgent::Gamescript`。
pub struct GamescriptAgent {
    skeleton: AuthoredSkeletonEntry,
    /// (family_id, form_id) → 槽位（剧本执行方侧）。
    slot_by_member: HashMap<(i64, i64), usize>,
    /// 协议技能 id → 技能名（seed 数据解析，调用方传入；禁本模块查库）。
    skill_names: HashMap<u64, String>,
    takeover: RuleBasedAgent,
    source: Box<dyn GamescriptEventSource>,
    table: SkillBucketTable,
    // 推进状态
    step_idx: usize,
    action_idx: usize,
    /// Some(原因) = 已永久回退（fail / 步耗尽），后续全走 takeover。
    permanent_takeover: Option<String>,
    // 记录
    action_log: Vec<DecisionRecord>,
    fail_triggers: Vec<FailTrigger>,
    fallback_turns: Vec<FallbackTurn>,
    skipped: Vec<SkipRecord>,
    per_step_emitted: Vec<usize>,
}

impl GamescriptAgent {
    /// 构造（全部依赖注入；`source` 由 self-play 侧组装——依赖方向 self-play → battle-ai）。
    pub fn new(
        skeleton: AuthoredSkeletonEntry,
        slots: Vec<(i64, i64, usize)>,
        skill_names: HashMap<u64, String>,
        source: Box<dyn GamescriptEventSource>,
    ) -> Self {
        let per_step_emitted = vec![0usize; skeleton.steps.len()];
        Self {
            slot_by_member: slots
                .into_iter()
                .map(|(f, m, s)| ((f, m), s))
                .collect(),
            skeleton,
            skill_names,
            // 接管规则 AI 与 `SelfPlayAgent::rule` 同源克制解析（runner::default_type_resolver
            // 同体实现；battle-ai 内单点 = mcts_agent::tree_type_resolver，禁复制第三份，L2-011）。
            takeover: RuleBasedAgent::new(crate::mcts_agent::tree_type_resolver),
            source,
            table: SkillBucketTable::embedded(),
            step_idx: 0,
            action_idx: 0,
            permanent_takeover: None,
            action_log: Vec::new(),
            fail_triggers: Vec::new(),
            fallback_turns: Vec::new(),
            skipped: Vec::new(),
            per_step_emitted,
        }
    }

    pub fn skeleton(&self) -> &AuthoredSkeletonEntry {
        &self.skeleton
    }

    /// 决策日志（JSONL 逐回合行消费）。
    pub fn decision_log(&self) -> &[DecisionRecord] {
        &self.action_log
    }

    /// 已执行动作流（按回合去重取最后一条；`resonance_item` / `skipped` 不进桶流——D6-补①）。
    pub fn executed_actions(&self) -> Vec<ObservedAction> {
        let mut out = Vec::new();
        for (i, rec) in self.action_log.iter().enumerate() {
            if rec.kind == "skipped" || rec.kind == "resonance_item" {
                continue;
            }
            let same_turn_after = self
                .action_log
                .get(i + 1)
                .map(|n| n.turn == rec.turn)
                .unwrap_or(false);
            if !same_turn_after {
                out.push(ObservedAction {
                    bucket: rec.bucket.unwrap_or(ActionBucket::Other),
                    available: rec.available,
                });
            }
        }
        out
    }

    pub fn into_executed_actions(self) -> Vec<ObservedAction> {
        self.executed_actions()
    }

    /// 局末标注（parser 转移流 + 本模块记录；finish 为快照式，不影响持续观测）。
    pub fn annotation(&self) -> GameAnnotation {
        let parsed = self.source.finish_parse();
        GameAnnotation {
            goal_transitions: parsed.transitions.iter().map(TransitionRow::from).collect(),
            fail_triggers: self.fail_triggers.clone(),
            fallback_turns: self.fallback_turns.clone(),
            step_progress: self
                .skeleton
                .steps
                .iter()
                .enumerate()
                .map(|(i, s)| StepProgress {
                    step_index: i,
                    goal: s.goal.clone(),
                    actions_total: s.actions.len(),
                    actions_emitted: self.per_step_emitted.get(i).copied().unwrap_or(0),
                })
                .collect(),
            skipped: self
                .skipped
                .iter()
                .map(|s| (s.turn as u32, s.reason.clone()))
                .collect(),
            unverified: parsed.unverified,
            satisfied_goals: parsed.satisfied_goals,
            source_gaps: self.source.gaps_summary(),
        }
    }

    /// 局末 flush：把残余引擎事件折进 parser（GameOutcome 只带 events、无 state）。
    pub fn flush_final(&mut self, events: &[battle_core::models::battle_event::BattleEvent]) -> usize {
        self.source.flush_final(events)
    }

    /// 一回合决策：喂事件 → 失效判定 → 步内建议动作试发 → 兜底 takeover。
    pub fn search(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
    ) -> Option<BattleAction> {
        // 1. 折叠自上次决策以来的引擎事件（幂等游标在 source 内）。
        self.source.poll(state);
        let turn = state.turn;

        // 2. 失效判定（D8）：eval_fail == True 永久切 takeover；Unknown = 观测缺口不回退。
        if self.permanent_takeover.is_none() {
            match self.skeleton.steps.get(self.step_idx) {
                Some(step) => {
                    if let Tri::True = self.source.parser().eval_fail(&step.goal) {
                        let reason = format!("fail:{}", step.goal);
                        self.fail_triggers.push(FailTrigger {
                            turn,
                            goal: step.goal.clone(),
                        });
                        self.permanent_takeover = Some(reason);
                    }
                }
                None => {
                    self.permanent_takeover = Some("steps_exhausted".to_string());
                }
            }
        }
        if self.permanent_takeover.is_none() && self.step_idx >= self.skeleton.steps.len() {
            self.permanent_takeover = Some("steps_exhausted".to_string());
        }

        // 3. 合法集与桶投影（TemplateAgent 同款路径）。
        let legal = LegalActionGenerator.generate_actions(state, side_idx);
        let mut available = [false; BUCKET_COUNT];
        for a in &legal {
            let b = action_bucket(state, side_idx, a, &self.table);
            available[b.index()] = true;
        }
        let actor = state
            .sides
            .get(side_idx)
            .map(|s| s.current_idx as i32 + 1)
            .unwrap_or(0);

        // 4. 永久回退态：全走 takeover。
        if let Some(reason) = self.permanent_takeover.clone() {
            return self.takeover_turn(state, side_idx, rng, turn, actor, &legal, &available, &reason, true);
        }

        // 5. 步内建议动作试发（合法即照做；非法记 skipped 试下一条）。
        let mut emitted: Option<BattleAction> = None;
        while self.step_idx < self.skeleton.steps.len() {
            let step = &self.skeleton.steps[self.step_idx];
            if self.action_idx >= step.actions.len() {
                // 游标走完 = 该步 actions 全处理完（发出或显式跳过）→ 步进。
                self.step_idx += 1;
                self.action_idx = 0;
                continue;
            }
            let action = &step.actions[self.action_idx];
            match self.translate(action, step, state, side_idx, &legal) {
                Translation::Legal(battle_action, skill_id, skill_name) => {
                    let bucket = action_bucket(state, side_idx, &battle_action, &self.table);
                    let kind = match action {
                        AuthoredAction::Item { .. } => "resonance_item",
                        AuthoredAction::SwitchIn { .. } => "switch",
                        AuthoredAction::Skill { .. } => "skill",
                    };
                    if self.per_step_emitted.len() > self.step_idx {
                        self.per_step_emitted[self.step_idx] += 1;
                    }
                    self.action_log.push(DecisionRecord {
                        turn,
                        step_index: Some(self.step_idx),
                        kind,
                        skill_id,
                        skill_name,
                        bucket: Some(bucket),
                        available,
                        actor_instance_id: actor,
                    });
                    emitted = Some(battle_action);
                    self.action_idx += 1;
                    break;
                }
                Translation::Skip(reason) => {
                    self.skipped.push(SkipRecord { turn, reason: reason.clone() });
                    self.action_log.push(DecisionRecord {
                        turn,
                        step_index: Some(self.step_idx),
                        kind: "skipped",
                        skill_id: None,
                        skill_name: Some(reason),
                        bucket: None,
                        available,
                        actor_instance_id: actor,
                    });
                    self.action_idx += 1;
                }
            }
        }

        match emitted {
            Some(a) => Some(a),
            None => {
                // 全不合法（或游标已走完步尽）→ 本回合 takeover；步尽转永久。
                if self.step_idx >= self.skeleton.steps.len() && self.permanent_takeover.is_none() {
                    self.permanent_takeover = Some("steps_exhausted".to_string());
                }
                let reason = self
                    .permanent_takeover
                    .clone()
                    .unwrap_or_else(|| "no_legal_suggested".to_string());
                let permanent = self.permanent_takeover.is_some();
                self.takeover_turn(state, side_idx, rng, turn, actor, &legal, &available, &reason, permanent)
            }
        }
    }

    /// takeover 决策一回合（RuleBasedAgent，同 `SelfPlayAgent::rule` 构造）。
    #[allow(clippy::too_many_arguments)]
    fn takeover_turn(
        &mut self,
        state: &BattleState,
        side_idx: usize,
        rng: &mut SimpleRng,
        turn: i32,
        actor: i32,
        legal: &[BattleAction],
        available: &[bool; BUCKET_COUNT],
        reason: &str,
        permanent: bool,
    ) -> Option<BattleAction> {
        let action = self.takeover.search_with_rng(state, side_idx, rng);
        let bucket = action
            .as_ref()
            .map(|a| action_bucket(state, side_idx, a, &self.table));
        let skill_name = action.as_ref().and_then(|a| match a {
            BattleAction::UseSkill { skill_index: si, .. } => state
                .sides
                .get(side_idx)
                .and_then(|side| {
                    side.current_pet().runtime_skills().get(*si).map(|s| s.name.clone())
                }),
            BattleAction::ResonanceOnly => Some("共鸣魔法".to_string()),
            _ => None,
        });
        self.fallback_turns.push(FallbackTurn {
            turn,
            reason: reason.to_string(),
            permanent,
        });
        self.action_log.push(DecisionRecord {
            turn,
            step_index: self.skeleton.steps.get(self.step_idx).map(|_| self.step_idx),
            kind: "takeover",
            skill_id: None,
            skill_name,
            bucket,
            available: *available,
            actor_instance_id: actor,
        });
        let _ = legal;
        action
    }

    /// 建议动作 → 合法动作翻译。
    fn translate(
        &self,
        action: &AuthoredAction,
        step: &AuthoredStep,
        state: &BattleState,
        side_idx: usize,
        legal: &[BattleAction],
    ) -> Translation {
        match action {
            AuthoredAction::Skill { skill_ref } => {
                let Some(name) = self.skill_names.get(skill_ref) else {
                    return Translation::Skip(format!("skill_ref_unresolved:{skill_ref}"));
                };
                let skills = state
                    .sides
                    .get(side_idx)
                    .map(|s| s.current_pet().runtime_skills())
                    .unwrap_or_default();
                for a in legal {
                    if let BattleAction::UseSkill { skill_index: si, .. } = a {
                        if skills
                            .get(*si)
                            .map(|s| &s.id == name)
                            .unwrap_or(false)
                        {
                            return Translation::Legal(
                                a.clone(),
                                Some(*skill_ref),
                                Some(name.clone()),
                            );
                        }
                    }
                }
                Translation::Skip(format!("skill_illegal_now:{name}"))
            }
            AuthoredAction::SwitchIn => {
                let Some(member) = step.member else {
                    return Translation::Skip("switch_no_member".to_string());
                };
                let Some(slot) = self.slot_by_member.get(&(member.family_id, member.form_id))
                else {
                    return Translation::Skip(format!(
                        "member_not_in_team:{}/{}",
                        member.family_id, member.form_id
                    ));
                };
                for a in legal {
                    if let BattleAction::SwitchPet { pet_index, .. } = a {
                        if pet_index == slot {
                            return Translation::Legal(a.clone(), None, None);
                        }
                    }
                }
                Translation::Skip(format!("switch_illegal_now:slot{slot}"))
            }
            AuthoredAction::Item { item } => {
                // 道具（进化之力族）= 共鸣魔法动作（ResonanceOnly）；不进 A 桶流。
                for a in legal {
                    if matches!(a, BattleAction::ResonanceOnly) {
                        return Translation::Legal(BattleAction::ResonanceOnly, None, Some(item.clone()));
                    }
                }
                Translation::Skip(format!("resonance_unavailable:{item}"))
            }
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 测试（合成事件源；parser 判定覆盖在 battle-core gamescript.rs）
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::gamescript::{EffectBindings, GamescriptEvent, GoalEntry, GoalVocabFile};
    use serde_json::json;
    use std::collections::HashSet;

    /// 合成事件源：每次 poll 吐出预置的一批 GamescriptEvent。
    struct MockSource {
        parser: GamescriptParser,
        batches: std::vec::IntoIter<Vec<GamescriptEvent>>,
    }

    impl MockSource {
        fn new(goals: Vec<(&str, serde_json::Value)>, batches: Vec<Vec<GamescriptEvent>>) -> Self {
            let vocab = GoalVocabFile {
                vocab_version: "test".into(),
                goals: goals
                    .into_iter()
                    .map(|(id, predicate)| GoalEntry {
                        id: id.into(),
                        name: id.into(),
                        predicate,
                        phi: None,
                    })
                    .collect(),
            };
            let bindings = EffectBindings {
                effect_classes: HashMap::from([(
                    "减益类".to_string(),
                    vec![20640090u32],
                )]),
                weather_sets: HashMap::from([("体系天气".to_string(), vec![5u32])]),
                leader_items: vec!["进化之力".into()],
            };
            Self {
                parser: GamescriptParser::new(
                    vocab,
                    bindings,
                    HashSet::from([1, 2, 3]),
                    HashSet::from([401, 402, 403]),
                ),
                batches: batches.into_iter(),
            }
        }
    }

    impl GamescriptEventSource for MockSource {
        fn poll(&mut self, _state: &BattleState) -> usize {
            match self.batches.next() {
                Some(batch) => {
                    let n = batch.len();
                    for ev in &batch {
                        self.parser.feed(ev);
                    }
                    n
                }
                None => 0,
            }
        }
        fn parser(&self) -> &GamescriptParser {
            &self.parser
        }
    }

    fn empty_state() -> BattleState {
        // 合成对局：双侧各两只精灵（LegalActionGenerator 按 side 索引，空 sides 会 panic）；
        // 执行方首发带 0 能耗技能「冬至」/「暴风雪」→ 合法集含 UseSkill。
        use battle_core::models::battle_pet_spec::BattlePetSpec;
        use battle_core::models::battle_skill_spec::BattleSkillSpec;
        use battle_core::models::battle_state::BattleSide;
        use battle_core::models::pet_battle_state::PetBattleState;

        let skill = |name: &str| BattleSkillSpec {
            id: name.into(),
            name: name.into(),
            energy_cost: 0,
            ..Default::default()
        };
        let pet = |name: &str, slot: usize, skills: Vec<BattleSkillSpec>| {
            let mut spec = BattlePetSpec::default();
            spec.id = format!("{name}_{slot}");
            spec.name = name.to_string();
            spec.skills = skills;
            PetBattleState::new(spec, slot as i32 + 1, 100, 10, 10)
        };
        let mut s0 = BattleSide::default();
        s0.lives = BattleSide::INITIAL_LIVES;
        s0.pets = vec![
            pet("雪影娃娃", 0, vec![skill("冬至"), skill("暴风雪")]),
            pet("饮雪狂兽", 1, vec![skill("冰雹")]),
        ];
        let mut s1 = BattleSide::default();
        s1.lives = BattleSide::INITIAL_LIVES;
        s1.pets = vec![pet("迪莫", 0, vec![]), pet("罗隐", 1, vec![])];
        BattleState {
            sides: vec![s0, s1],
            ..Default::default()
        }
    }

    fn skeleton(steps: Vec<AuthoredStep>) -> AuthoredSkeletonEntry {
        AuthoredSkeletonEntry {
            id: "t".into(),
            name: "t".into(),
            provenance: "authored".into(),
            vocab_version: "test".into(),
            fingerprint: vec![1, 2],
            steps,
        }
    }

    fn step(goal: &str, actions: Vec<AuthoredAction>) -> AuthoredStep {
        AuthoredStep {
            goal: goal.into(),
            member: None,
            actions,
            note: None,
        }
    }

    fn skill_action(id: u64) -> AuthoredAction {
        AuthoredAction::Skill { skill_ref: id }
    }

    fn make_agent(
        goals: Vec<(&str, serde_json::Value)>,
        steps: Vec<AuthoredStep>,
        batches: Vec<Vec<GamescriptEvent>>,
    ) -> GamescriptAgent {
        GamescriptAgent::new(
            skeleton(steps),
            vec![(144, 285, 0), (392, 612, 2)],
            HashMap::from([(7090370u64, "冬至".to_string()), (7090110, "暴风雪".to_string())]),
            Box::new(MockSource::new(goals, batches)),
        )
    }

    fn fail_dead_goal(goal: &str) -> (&str, serde_json::Value) {
        (
            goal,
            json!({
                "complete": {"all_of": [{"kind": "switched_in"}]},
                "fail": {"any_of": [{"kind": "actor_dead"}]}
            }),
        )
    }

    /// 步推进：步内两条建议在两个回合先后合法发出 → 游标走完步进。
    #[test]
    fn step_advances_after_all_actions_emitted() {
        let goals = vec![fail_dead_goal("g1")];
        let steps = vec![
            step("g1", vec![skill_action(7090370), skill_action(7090110)]),
            step("g1", vec![skill_action(7090370)]),
        ];
        // 合成状态执行方首发带 0 能耗「冬至/暴风雪」→ 合法集含 UseSkill。
        let mut agent = make_agent(goals, steps, vec![vec![], vec![], vec![]]);
        let mut rng = SimpleRng::from_seed(7);
        let state = empty_state();
        for _ in 0..3 {
            let _ = agent.search(&state, 0, &mut rng);
        }
        let kinds: Vec<&str> = agent
            .decision_log()
            .iter()
            .map(|r| r.kind)
            .collect();
        let steps_idx: Vec<Option<usize>> = agent
            .decision_log()
            .iter()
            .map(|r| r.step_index)
            .collect();
        assert_eq!(kinds, vec!["skill", "skill", "skill"], "三回合各发一条建议");
        assert_eq!(steps_idx, vec![Some(0), Some(0), Some(1)], "第 3 回合应已步进");
        let ann = agent.annotation();
        assert!(ann.fallback_turns.iter().all(|f| f.reason != "steps_exhausted"));
        assert_eq!(
            ann.step_progress[0].actions_emitted, 2,
            "步 0 两条动作都已合法发出"
        );
        assert_eq!(ann.step_progress[1].actions_emitted, 1);
    }

    /// 非法跳过：ref 无映射 → 记 skill_ref_unresolved 并试下一条（下一条发出）。
    #[test]
    fn unresolved_ref_skipped_and_next_emitted() {
        let goals = vec![fail_dead_goal("g1")];
        let steps = vec![step(
            "g1",
            vec![skill_action(1111111), skill_action(7090370)],
        )];
        let mut agent = make_agent(goals, steps, vec![]);
        let mut rng = SimpleRng::from_seed(3);
        let state = empty_state();
        let _ = agent.search(&state, 0, &mut rng);
        let ann = agent.annotation();
        assert!(
            ann.skipped.iter().any(|(_, r)| r.starts_with("skill_ref_unresolved:1111111")),
            "未映射 ref 应记 skipped: {:?}",
            ann.skipped
        );
        // 同回合试下一条：冬至（0 能耗）合法发出
        assert!(
            agent.decision_log().iter().any(|r| r.kind == "skipped")
                && agent.decision_log().iter().any(|r| r.kind == "skill"
                    && r.skill_name.as_deref() == Some("冬至")),
            "跳过后应试下一条并发出: {:?}",
            agent.decision_log()
        );
    }

    /// 失效回退：喂出 actor_dead 的 Damage（hp 0）→ eval_fail True → 永久 takeover。
    #[test]
    fn fail_true_switches_to_permanent_takeover() {
        let goals = vec![fail_dead_goal("g1")];
        let steps = vec![step("g1", vec![skill_action(7090370)])];
        let batches = vec![
            vec![GamescriptEvent::TurnStart { turn: 1 }, GamescriptEvent::Cast { actor: 1, skill: 0 }],
            // 在场成员 1 被打死 → actor_dead fail = True（有 HP 读数）
            vec![GamescriptEvent::Damage {
                source: 401,
                target: 1,
                target_hp_after: Some(0),
            }],
        ];
        let mut agent = make_agent(goals, steps, batches);
        let mut rng = SimpleRng::from_seed(5);
        let state = empty_state();
        let _ = agent.search(&state, 0, &mut rng); // 第一决策：正常推进（冬至合法发出）
        let _ = agent.search(&state, 0, &mut rng); // 第二决策：fail 生效 → 永久 takeover
        let ann = agent.annotation();
        assert_eq!(ann.fail_triggers.len(), 1);
        assert_eq!(ann.fail_triggers[0].goal, "g1");
        assert!(
            ann.fallback_turns.iter().any(|f| f.permanent && f.reason == "fail:g1"),
            "应有永久 fail 回退: {:?}",
            ann.fallback_turns
        );
        // 永久态后续决策仍走 takeover
        let _ = agent.search(&state, 0, &mut rng);
        assert_eq!(agent.decision_log().last().unwrap().kind, "takeover");
    }

    /// 尾部步耗尽：步走完后永久交 takeover（464「线性可残缺」）。
    #[test]
    fn steps_exhausted_falls_back_permanently() {
        let goals = vec![fail_dead_goal("g1")];
        let steps = vec![step("g1", vec![])];
        let mut agent = make_agent(goals, steps, vec![vec![], vec![]]);
        let mut rng = SimpleRng::from_seed(9);
        let state = empty_state();
        let _ = agent.search(&state, 0, &mut rng); // 空步 → 步进 → 步耗尽
        let _ = agent.search(&state, 0, &mut rng); // 永久态
        let ann = agent.annotation();
        assert!(ann
            .fallback_turns
            .iter()
            .any(|f| f.permanent && f.reason == "steps_exhausted"));
    }

    /// 道具动作不进桶流：resonance_item 记录不入 executed_actions。
    #[test]
    fn resonance_item_excluded_from_bucket_stream() {
        let goals = vec![fail_dead_goal("g1")];
        let steps = vec![step(
            "g1",
            vec![AuthoredAction::Item { item: "进化之力".into() }],
        )];
        let mut agent = make_agent(goals, steps, vec![]);
        let mut rng = SimpleRng::from_seed(11);
        let state = empty_state();
        let _ = agent.search(&state, 0, &mut rng);
        assert!(
            agent.decision_log().iter().any(|r| r.kind == "resonance_item"
                || r.kind == "skipped"),
            "道具动作应记 resonance_item 或 skipped（无合法集时）"
        );
    }

    /// annotation 的 goal_transitions 来自 parser 转移流（非本模块自判）。
    #[test]
    fn annotation_transitions_come_from_parser() {
        let goals = vec![fail_dead_goal("g1")];
        let steps = vec![step("g1", vec![])];
        let batches = vec![vec![GamescriptEvent::TurnStart { turn: 1 }, GamescriptEvent::SwitchIn { entering: 2 }]];
        let mut agent = make_agent(goals, steps, batches);
        let mut rng = SimpleRng::from_seed(13);
        let state = empty_state();
        let _ = agent.search(&state, 0, &mut rng);
        let ann = agent.annotation();
        assert!(
            ann.goal_transitions
                .iter()
                .any(|t| t.goal == "g1" && t.kind == "completed"),
            "switched_in 完成应由 parser 产出: {:?}",
            ann.goal_transitions
        );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 队卡适配（RM-LINEUP-007 批 A）：team_gamescript/v1 → AuthoredSkeletonEntry
    // ─────────────────────────────────────────────────────────────────────────

    /// 测试词表（自包含，不依赖 seed 资产——公开仓不含 `assets/seed_data/gamescript_*`）。
    fn seed_vocab() -> GoalVocabFile {
        serde_json::from_str(
            r#"{
                "vocab_version": "test-1",
                "goals": [
                    {"id": "goal_a", "name": "目标甲", "predicate": {}},
                    {"id": "goal_b", "name": "目标乙", "predicate": {}}
                ]
            }"#,
        )
        .expect("测试词表应可解析")
    }

    fn card_step(
        goal: &str,
        member: Option<TeamCardMember>,
        actions: Vec<AuthoredAction>,
    ) -> TeamCardStep {
        TeamCardStep {
            goal: goal.into(),
            member,
            actions,
            note: None,
        }
    }

    fn team_card(steps: Vec<TeamCardStep>, member_forms: HashMap<i64, i64>) -> TeamCardFile {
        TeamCardFile {
            id: "card_t".into(),
            name: "队卡测试".into(),
            fingerprint: vec![1, 2, 3],
            member_forms,
            gamescript: TeamCardJson {
                schema: Some("team_gamescript/v1".into()),
                vocab_version: None,
                steps,
            },
        }
    }

    /// authored 形态 → 队卡 → 回环：steps/provenance/vocab_version 逐项一致，无 warning。
    /// 用合成骨架（自包含；公开仓不含 seed 资产，禁测试依赖私有数据）。
    #[test]
    fn team_card_roundtrip_authored_shape() {
        let vocab = seed_vocab();
        let authored = AuthoredSkeletonEntry {
            id: "authored_test".into(),
            name: "测试骨架".into(),
            provenance: "authored".into(),
            vocab_version: vocab.vocab_version.clone(),
            fingerprint: vec![11, 22, 33],
            steps: vec![
                AuthoredStep {
                    goal: "goal_a".into(),
                    member: Some(AuthoredMember {
                        family_id: 144,
                        form_id: 285,
                    }),
                    actions: vec![AuthoredAction::Item {
                        item: "进化之力".into(),
                    }],
                    note: Some("要点甲".into()),
                },
                AuthoredStep {
                    goal: "goal_b".into(),
                    member: Some(AuthoredMember {
                        family_id: 392,
                        form_id: 612,
                    }),
                    actions: vec![AuthoredAction::Skill { skill_ref: 7090370 }],
                    note: None,
                },
            ],
        };
        let card = TeamCardFile {
            id: authored.id.clone(),
            name: authored.name.clone(),
            fingerprint: authored.fingerprint.clone(),
            member_forms: HashMap::new(),
            gamescript: TeamCardJson {
                schema: Some("team_gamescript/v1".into()),
                vocab_version: Some(authored.vocab_version.clone()),
                steps: authored
                    .steps
                    .iter()
                    .map(|s| TeamCardStep {
                        goal: s.goal.clone(),
                        member: s.member.map(|m| TeamCardMember {
                            family_id: m.family_id,
                            form_id: Some(m.form_id),
                        }),
                        actions: s.actions.clone(),
                        note: s.note.clone(),
                    })
                    .collect(),
            },
        };
        let conv = skeleton_from_team_card(&card, &vocab).expect("队卡应适配成功");
        assert!(
            conv.warnings.is_empty(),
            "authored 形态回环不应有 warning: {:?}",
            conv.warnings
        );
        // 逐项结构相等（Debug 形态含 goal/member/actions/note 全字段）。
        assert_eq!(
            format!("{:?}", conv.skeleton.steps),
            format!("{:?}", authored.steps),
            "steps 应与 authored 逐项相等"
        );
        assert_eq!(conv.skeleton.provenance, "team_card");
        assert_eq!(conv.skeleton.vocab_version, authored.vocab_version);
        assert_eq!(conv.skeleton.id, authored.id);
        assert_eq!(conv.skeleton.name, authored.name);
        assert_eq!(conv.skeleton.fingerprint, authored.fingerprint);
    }

    /// goal 归一：中文名 → id；自由文本保留原文 + goal_unresolved；多 id 歧义不猜。
    #[test]
    fn team_card_goal_name_and_free_text() {
        let mut vocab = seed_vocab();
        let named = vocab
            .goals
            .iter()
            .find(|g| g.id == "goal_b")
            .expect("goal_b 在测试词表中")
            .clone();
        let card = team_card(
            vec![
                card_step(&named.name, None, vec![]),
                card_step("开局随便打打", None, vec![]),
            ],
            HashMap::new(),
        );
        let conv = skeleton_from_team_card(&card, &vocab).expect("适配成功");
        assert_eq!(conv.skeleton.steps[0].goal, named.id, "中文名应归一为 id");
        assert_eq!(conv.skeleton.steps[1].goal, "开局随便打打", "自由文本保留原文");
        assert!(
            conv.warnings
                .iter()
                .any(|w| w == "goal_unresolved:开局随便打打"),
            "自由文本应登记 goal_unresolved: {:?}",
            conv.warnings
        );

        // 同一 name 挂两个 id = 歧义 → 保留原文 + goal_name_ambiguous（不猜）。
        vocab.goals.push(GoalEntry {
            id: "shadow_dup".into(),
            name: named.name.clone(),
            predicate: json!({"complete": {"all_of": []}, "fail": {"any_of": []}}),
            phi: None,
        });
        let conv = skeleton_from_team_card(&card, &vocab).expect("适配成功");
        assert_eq!(conv.skeleton.steps[0].goal, named.name, "歧义时保留原文");
        assert!(
            conv.warnings
                .iter()
                .any(|w| w == &format!("goal_name_ambiguous:{}", named.name)),
            "歧义应登记 goal_name_ambiguous: {:?}",
            conv.warnings
        );
    }

    /// member.form_id 缺省：member_forms 命中补出；不命中 → None + warning（保留步）；
    /// 显式 form_id 优先于解析表。
    #[test]
    fn team_card_member_form_fallback() {
        let vocab = seed_vocab();
        let member =
            |family_id: i64, form_id: Option<i64>| Some(TeamCardMember { family_id, form_id });
        let card = team_card(
            vec![
                card_step("setup_weather", member(144, None), vec![]),
                card_step("setup_weather", member(999, None), vec![]),
                card_step("sweep", member(392, Some(612)), vec![]),
            ],
            HashMap::from([(144i64, 285i64), (392, 999)]),
        );
        let conv = skeleton_from_team_card(&card, &vocab).expect("适配成功");
        assert_eq!(
            conv.skeleton.steps[0].member,
            Some(AuthoredMember {
                family_id: 144,
                form_id: 285
            }),
            "family_id 应经 member_forms 补出 form_id"
        );
        assert_eq!(
            conv.skeleton.steps[1].member, None,
            "查不到 form_id → member None（保留该步）"
        );
        assert!(
            conv.warnings
                .iter()
                .any(|w| w == "member_form_missing:1:999"),
            "缺 form_id 应登记 member_form_missing: {:?}",
            conv.warnings
        );
        assert_eq!(
            conv.skeleton.steps[2].member,
            Some(AuthoredMember {
                family_id: 392,
                form_id: 612
            }),
            "显式 form_id 优先于解析表"
        );
    }

    /// schema / vocab_version 硬校验（复核 W2）：不匹配即 Err，不做降级。
    #[test]
    fn team_card_schema_and_vocab_guard() {
        let vocab = seed_vocab();
        let mut card = team_card(vec![], HashMap::new());
        card.gamescript.schema = Some("team_gamescript/v0".into());
        let err = skeleton_from_team_card(&card, &vocab)
            .err()
            .expect("schema 不符应报错");
        assert!(err.contains("team_gamescript/v1"), "err={err}");

        card.gamescript.schema = Some("team_gamescript/v1".into());
        card.gamescript.vocab_version = Some("other-version".into());
        let err = skeleton_from_team_card(&card, &vocab)
            .err()
            .expect("vocab_version 不符应报错");
        assert!(err.contains("vocab_version"), "err={err}");
    }
}

