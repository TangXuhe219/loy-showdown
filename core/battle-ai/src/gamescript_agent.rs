//! 预设AI极简执行器（ADR-466 D8 · S3 批3）。
//!
//! ## 当前实际实现效果（D8 口径逐条落位）
//! - 消费 authored 手工骨架（`assets/seed_data/gamescript_authored_v1.json`，结构 =
//!   `docs/contracts/team_gamescript_v1.md` §1 的 steps 同构：`goal/member/actions`）；
//! - **推进口径（D8）**：当前步建议动作合法即照做；**步推进 = 该步所有关系组/并列做法处理完
//!   （合法发出或显式跳过）→ 下一步**；动作非法（能量不足/冷却/目标不可用等）→ 记
//!   `skipped` 原因后试下一条；一步内全部建议都发不出 → 本回合交 takeover 并记录；
//! - **v1.3 并列关系（ADR-482 D4）**：动作组 `or` 任选其一命中即整组完成、`all` 逐条都做
//!   不分先后；步骤做法 `routeRelation=or` 任选一条做法（命中后锁定走完）、`all` 所有做法都做；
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

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::team_plan::{PlanPriorAction, PlanPriorHint};
use crate::perception::intent::{
    action_bucket, ActionBucket, LibraryEntry, MinedLibrary, ObservedAction, SkillBucketTable,
    StepActionRef, BUCKET_COUNT,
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

/// 动作级并列关系（契约 v1.3）：定义在「与上一个动作」之间。
/// `Seq` = 顺序（缺省，兼容旧数据）；`Or` = 或者（任选其一）；`All` = 并列（都做，不分先后）。
/// `Invalid` = 非法值（读取态容忍，适配时显式 warning 并降级 Seq，对齐契约 §3 relation_invalid）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ActionJoin {
    #[default]
    Seq,
    Or,
    All,
    Invalid,
}

impl<'de> Deserialize<'de> for ActionJoin {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(match value.as_str() {
            Some("seq") => ActionJoin::Seq,
            Some("or") => ActionJoin::Or,
            Some("all") => ActionJoin::All,
            _ => ActionJoin::Invalid,
        })
    }
}

/// 步骤内多条做法的关系：`Or` = 或者（任选其一）；`All` = 并列（都做，不分先后）。
/// `Invalid` = 非法值（读取态容忍，适配时显式 warning 并降级 Or，对齐契约 §3 relation_invalid）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RouteRelation {
    #[default]
    Or,
    All,
    Invalid,
}

impl<'de> Deserialize<'de> for RouteRelation {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        Ok(match value.as_str() {
            Some("or") => RouteRelation::Or,
            Some("all") => RouteRelation::All,
            _ => RouteRelation::Invalid,
        })
    }
}

/// 并列做法（契约 v1.3 `routes[]` 条目）。主做法仍由 step.member/actions/action_joins/note 承载。
#[derive(Debug, Clone, Deserialize)]
pub struct AuthoredRoute {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub member: Option<AuthoredMember>,
    #[serde(default)]
    pub actions: Vec<AuthoredAction>,
    #[serde(default)]
    pub action_joins: Vec<ActionJoin>,
    #[serde(default)]
    pub note: Option<String>,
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
    /// v1.3：与 actions 对齐的动作关系（缺省/短于 actions = Seq）。
    #[serde(default)]
    pub action_joins: Vec<ActionJoin>,
    /// v1.3：额外并列做法（主做法之外）。
    #[serde(default)]
    pub routes: Vec<AuthoredRoute>,
    /// v1.3：主做法与 routes 的关系（缺省 Or）。
    #[serde(default)]
    pub route_relation: RouteRelation,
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
// mined 库适配（`gamescript_library.json` → [AuthoredSkeletonEntry]）
//
// 入口 = [skeleton_from_mined_entry]：把 mined 库条目（148 条指纹级画像）的某个
// variant 无损投影为 GamescriptAgent 可执行骨架（保留 skill/item/switch_in 动作、
// member 身份、指纹、support/截断等缺口以 warnings 显式登记，L1-019）。
// 命名契约：`mined_e<entry_index>_v<variant_index>`（稳定、可复现、不与 authored 冲突）。
// ─────────────────────────────────────────────────────────────────────────────

/// mined 骨架 id 前缀（`mined_e<index>_v<variant>`）。
pub const MINED_SKELETON_PREFIX: &str = "mined_e";

/// mined 条目/变体 → 稳定骨架 id。
pub fn mined_skeleton_id(entry_index: usize, variant_index: usize) -> String {
    format!("{MINED_SKELETON_PREFIX}{entry_index}_v{variant_index}")
}

/// 解析 mined 骨架 id；非该格式返回 None（调用方回落 authored 查找）。
pub fn parse_mined_skeleton_id(id: &str) -> Option<(usize, usize)> {
    let rest = id.strip_prefix(MINED_SKELETON_PREFIX)?;
    let (entry, variant) = rest.split_once("_v")?;
    if entry.is_empty() || variant.is_empty() {
        return None;
    }
    if !entry.bytes().all(|b| b.is_ascii_digit()) || !variant.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((entry.parse().ok()?, variant.parse().ok()?))
}

/// mined 库骨架适配结果（骨架 + 显式降级/缺口警告）。
pub struct MinedSkeletonConversion {
    pub skeleton: AuthoredSkeletonEntry,
    pub warnings: Vec<String>,
}

fn mined_member_to_authored(
    member: &crate::perception::intent::StepMember,
    step_idx: usize,
    warnings: &mut Vec<String>,
) -> Option<AuthoredMember> {
    match (
        i64::try_from(member.family_id),
        i64::try_from(member.form_id),
    ) {
        (Ok(family_id), Ok(form_id)) => Some(AuthoredMember { family_id, form_id }),
        _ => {
            warnings.push(format!("mined_member_out_of_range:{step_idx}"));
            None
        }
    }
}

/// mined 条目（`LibraryEntry`）的单个 variant → `AuthoredSkeletonEntry`（纯函数）。
///
/// 逐动作显式投影，不猜：
/// - `skill` 需 `ref` 为数字 id；`item` 需 `ref` 为道具名；`switch_in` 无 ref（若带
///   member ref 且步 member 缺省则回填 member，否则忽略并留 warning）；
/// - 其它/缺失/不匹配 ref → 该动作跳过并记 `mined_action_*` warning；步本身保留；
/// - variant 的 `goal_seq` 步数 > `steps.len()`（库截前 8 步）→ `mined_steps_truncated`；
/// - entry 的 `sample_insufficient` / `unresolved_conf` / 低 support → 显式 warning。
pub fn skeleton_from_mined_entry(
    entry: &LibraryEntry,
    entry_index: usize,
    variant_index: usize,
) -> Result<MinedSkeletonConversion, String> {
    let variant = entry
        .variants
        .get(variant_index)
        .ok_or_else(|| {
            format!(
                "mined 条目 {entry_index} 无 variant {variant_index}（共 {}）",
                entry.variants.len()
            )
        })?;
    let mut warnings = Vec::new();
    if entry.sample_insufficient {
        warnings.push("mined_sample_insufficient".to_string());
    }
    let unresolved_present = match &entry.unresolved_conf {
        serde_json::Value::Null => false,
        serde_json::Value::Object(m) => !m.is_empty(),
        serde_json::Value::Array(a) => !a.is_empty(),
        serde_json::Value::String(s) => !s.trim().is_empty(),
        _ => true,
    };
    if unresolved_present {
        warnings.push("mined_unresolved_conf_present".to_string());
    }
    if entry.support < 2 {
        warnings.push(format!("mined_support_low:{}", entry.support));
    }
    if variant.support > 0 && variant.support < entry.support {
        warnings.push(format!(
            "mined_variant_support:{}/{}",
            variant.support, entry.support
        ));
    }
    let goal_seq_steps = variant
        .goal_seq
        .split("->")
        .filter(|s| !s.trim().is_empty())
        .count();
    if goal_seq_steps > variant.steps.len() {
        warnings.push(format!(
            "mined_steps_truncated:{}/{}",
            goal_seq_steps,
            variant.steps.len()
        ));
    }

    let mut steps = Vec::with_capacity(variant.steps.len());
    for (step_idx, step) in variant.steps.iter().enumerate() {
        let goal = step.goal.trim().to_string();
        if goal.is_empty() {
            warnings.push(format!("mined_goal_empty:{step_idx}"));
        }
        let mut member = step
            .member
            .as_ref()
            .and_then(|m| mined_member_to_authored(m, step_idx, &mut warnings));
        // switch_in 若带 member ref 且步 member 缺省，回填（仅取首个，显式不猜）。
        if member.is_none() {
            for action in &step.actions {
                if action.kind == "switch_in" {
                    if let Some(StepActionRef::Member {
                        family_id,
                        form_id,
                    }) = &action.action_ref
                    {
                        let m = crate::perception::intent::StepMember {
                            family_id: *family_id,
                            form_id: *form_id,
                        };
                        member = mined_member_to_authored(&m, step_idx, &mut warnings);
                        break;
                    }
                }
            }
        }
        let mut actions_json = Vec::new();
        for (action_idx, action) in step.actions.iter().enumerate() {
            match action.kind.as_str() {
                "skill" => match &action.action_ref {
                    Some(StepActionRef::Skill(id)) => {
                        actions_json.push(serde_json::json!({"type": "skill", "ref": *id}));
                    }
                    _ => warnings.push(format!(
                        "mined_action_ref_mismatch:{step_idx}:{action_idx}:skill"
                    )),
                },
                "item" => match &action.action_ref {
                    Some(StepActionRef::Item(name)) if !name.trim().is_empty() => {
                        actions_json
                            .push(serde_json::json!({"type": "item", "ref": name.trim()}));
                    }
                    _ => warnings.push(format!(
                        "mined_action_ref_mismatch:{step_idx}:{action_idx}:item"
                    )),
                },
                "switch_in" => {
                    if let Some(ref_id) = &action.action_ref {
                        if !matches!(ref_id, StepActionRef::Member { .. }) {
                            warnings.push(format!(
                                "mined_switch_in_ref_ignored:{step_idx}:{action_idx}"
                            ));
                        }
                    }
                    actions_json.push(serde_json::json!({"type": "switch_in"}));
                }
                other => warnings.push(format!(
                    "mined_action_kind_unknown:{step_idx}:{action_idx}:{other}"
                )),
            }
        }
        if !step.actions.is_empty() && actions_json.is_empty() {
            warnings.push(format!("mined_step_actions_unmapped:{step_idx}"));
        }
        // 经 JSON 反序列化到 `AuthoredStep`：避免跨版本结构体新增字段（v1.5 条件/关系）
        // 在公开/私有基线之间产生编译分叉（serde default 自动补齐旧字段）。
        let mut step_json = serde_json::json!({
            "goal": goal,
            "actions": actions_json,
        });
        if let Some(member) = member {
            step_json["member"] = serde_json::json!({
                "family_id": member.family_id,
                "form_id": member.form_id,
            });
        }
        let authored_step: AuthoredStep = serde_json::from_value(step_json)
            .map_err(|e| format!("mined 步 {step_idx} 转 AuthoredStep 失败: {e}"))?;
        steps.push(authored_step);
    }

    Ok(MinedSkeletonConversion {
        skeleton: AuthoredSkeletonEntry {
            id: mined_skeleton_id(entry_index, variant_index),
            name: format!(
                "mined#{} v{} (support={}, freq={:.1}%)",
                entry_index, variant_index, entry.support, variant.freq
            ),
            provenance: if entry.provenance.trim().is_empty() {
                "mined".to_string()
            } else {
                entry.provenance.clone()
            },
            vocab_version: entry.vocab_version.clone(),
            fingerprint: entry.fingerprint.clone(),
            steps,
        },
        warnings,
    })
}

/// 读取 mined 库文件并按稳定 id 取单个 variant 骨架。
pub fn load_mined_skeleton(
    path: &std::path::Path,
    skeleton_id: &str,
) -> Result<MinedSkeletonConversion, String> {
    let (entry_index, variant_index) = parse_mined_skeleton_id(skeleton_id)
        .ok_or_else(|| format!("非法 mined 骨架 id `{skeleton_id}`（应为 mined_e<idx>_v<variant>）"))?;
    let bytes = std::fs::read(path)
        .map_err(|e| format!("读取 mined 剧本库失败 {}: {e}", path.display()))?;
    let library: MinedLibrary = serde_json::from_slice(&bytes)
        .map_err(|e| format!("mined 剧本库 JSON 解析失败: {e}"))?;
    let entry = library.entries.get(entry_index).ok_or_else(|| {
        format!(
            "mined 条目 {entry_index} 越界（共 {} 条）",
            library.entries.len()
        )
    })?;
    skeleton_from_mined_entry(entry, entry_index, variant_index)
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

/// 队卡动作（带 v1.3 `join`；转换时拆成 AuthoredAction + ActionJoin）。
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type")]
pub enum TeamCardAction {
    #[serde(rename = "skill")]
    Skill {
        #[serde(rename = "ref")]
        skill_ref: u64,
        #[serde(default)]
        join: ActionJoin,
    },
    #[serde(rename = "item")]
    Item {
        #[serde(rename = "ref")]
        item: String,
        #[serde(default)]
        join: ActionJoin,
    },
    #[serde(rename = "switch_in")]
    SwitchIn {
        #[serde(default)]
        join: ActionJoin,
    },
}

impl TeamCardAction {
    fn into_parts(self) -> (AuthoredAction, ActionJoin) {
        match self {
            TeamCardAction::Skill { skill_ref, join } => (AuthoredAction::Skill { skill_ref }, join),
            TeamCardAction::Item { item, join } => (AuthoredAction::Item { item }, join),
            TeamCardAction::SwitchIn { join } => (AuthoredAction::SwitchIn, join),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct TeamCardRoute {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub member: Option<TeamCardMember>,
    #[serde(default)]
    pub actions: Vec<TeamCardAction>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TeamCardStep {
    pub goal: String,
    #[serde(default)]
    pub member: Option<TeamCardMember>,
    #[serde(default)]
    pub actions: Vec<TeamCardAction>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub routes: Vec<TeamCardRoute>,
    /// v1.3：主做法与 routes 的关系（缺省 Or）。
    #[serde(default, rename = "routeRelation")]
    pub route_relation: Option<RouteRelation>,
    /// v1.2 旧自由文本并列（无结构化动作；AI 不执行，显式 warning 不静默）。
    #[serde(default)]
    pub alts: Vec<String>,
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

/// 成员引用解析（队卡 member.form_id 缺省 → member_forms 查询；查不到 = None + warning）。
fn resolve_card_member(
    raw: Option<TeamCardMember>,
    member_forms: &HashMap<i64, i64>,
    warning_prefix: &str,
    warnings: &mut Vec<String>,
) -> Option<AuthoredMember> {
    let m = raw?;
    match m
        .form_id
        .or_else(|| member_forms.get(&m.family_id).copied())
    {
        Some(form_id) => Some(AuthoredMember {
            family_id: m.family_id,
            form_id,
        }),
        None => {
            // 保留该步/做法：skill 动作仍可执行；switch_in 由 agent 记
            // `switch_no_member` 显式跳过（不在此丢步）。
            warnings.push(format!("{warning_prefix}:{}", m.family_id));
            None
        }
    }
}

/// 队卡动作/关系转换：拆分 AuthoredAction + join，并把非法 mix 归一为 Seq + 显式 warning
/// （与 Web `normalizeActionJoins` 同口径：首个动作必须 Seq；组内关系一致；组间以 Seq 分隔）。
fn convert_card_actions(
    raw: Vec<TeamCardAction>,
    step_idx: usize,
    route_tag: &str,
    warnings: &mut Vec<String>,
) -> (Vec<AuthoredAction>, Vec<ActionJoin>) {
    let mut actions = Vec::with_capacity(raw.len());
    let mut joins = Vec::with_capacity(raw.len());
    let mut group_rel = ActionJoin::Seq;
    for (i, item) in raw.into_iter().enumerate() {
        let (action, raw_join) = item.into_parts();
        let mut join = raw_join;
        if join == ActionJoin::Invalid {
            warnings.push(format!("action_join_invalid:{step_idx}:{route_tag}:{i}"));
            join = ActionJoin::Seq;
        }
        if i == 0 {
            if join != ActionJoin::Seq {
                warnings.push(format!("action_join_normalized:{step_idx}:{route_tag}:{i}:first"));
                join = ActionJoin::Seq;
            }
            group_rel = ActionJoin::Seq;
        } else if join == ActionJoin::Seq {
            group_rel = ActionJoin::Seq;
        } else if group_rel == ActionJoin::Seq {
            group_rel = join;
        } else if group_rel != join {
            warnings.push(format!("action_join_normalized:{step_idx}:{route_tag}:{i}:mixed"));
            join = ActionJoin::Seq;
            group_rel = ActionJoin::Seq;
        }
        actions.push(action);
        joins.push(join);
    }
    (actions, joins)
}

/// 队卡 → authored 骨架（纯函数，无 IO；词表由调用方注入单源）。
///
/// 规则（逐条显式）：
/// - `schema` 必须存在且 == `"team_gamescript/v1"`；`vocab_version` 有值须与词表一致；
/// - goal 归一（trim 后）：id 命中 → id；name 唯一命中 → id；name 多 id 歧义 →
///   保留原文 + `goal_name_ambiguous:<原文>`；不命中 → 保留原文 + `goal_unresolved:<原文>`；
/// - member：`form_id` 有值直接用；缺省查 `member_forms`；查不到 → member=None +
///   `member_form_missing:<step_idx>:<family_id>`（该步保留，switch_in 由 agent 显式跳过）；
/// - actions 原样透传（skill 协议 id / item 名 / switch_in），不做名称猜测；
/// - v1.3 关系：动作 `join` → `action_joins`，步骤 `routes`/`routeRelation` → `routes`/
///   `route_relation`；非法组关系归一为 Seq + `action_join_normalized:*` warning；
///   旧 v1.2 自由文本 `alts` 无结构化动作不可执行 → `legacy_alt_text_ignored:*` warning。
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

        let member = resolve_card_member(
            raw.member,
            &card.member_forms,
            &format!("member_form_missing:{step_idx}"),
            &mut warnings,
        );
        let (actions, action_joins) =
            convert_card_actions(raw.actions.clone(), step_idx, "main", &mut warnings);
        let mut routes = Vec::with_capacity(raw.routes.len());
        for (ridx, r) in raw.routes.iter().enumerate() {
            let route_member = resolve_card_member(
                r.member,
                &card.member_forms,
                &format!("member_form_missing:{step_idx}:r{ridx}"),
                &mut warnings,
            );
            let (route_actions, route_joins) =
                convert_card_actions(r.actions.clone(), step_idx, &format!("r{ridx}"), &mut warnings);
            routes.push(AuthoredRoute {
                label: r.label.clone(),
                member: route_member,
                actions: route_actions,
                action_joins: route_joins,
                note: r.note.clone(),
            });
        }
        if !raw.alts.is_empty() {
            warnings.push(format!(
                "legacy_alt_text_ignored:{step_idx}:{}",
                raw.alts.len()
            ));
        }
        let route_relation = match raw.route_relation {
            Some(RouteRelation::Invalid) => {
                warnings.push(format!("route_relation_invalid:{step_idx}"));
                RouteRelation::Or
            }
            Some(r) => r,
            None => RouteRelation::Or,
        };

        steps.push(AuthoredStep {
            goal,
            member,
            actions,
            note: raw.note.clone(),
            action_joins,
            routes,
            route_relation,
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
    /// RM-AI-031 资源消耗型达成代价 v2：每个 Completed 转移时的资源账本快照
    /// （口径近似登记见 [`GoalCostEvidenceRow`]）。
    #[serde(default)]
    pub goal_cost_evidence: Vec<GoalCostEvidenceRow>,
}

/// RM-AI-031 评估切片 · 资源消耗型达成代价 v2：goal `Completed` 时刻的资源账本快照。
///
/// 口径近似（L1-019 登记）：快照取「Completed 被观测到的下一个决策点」的
/// `goal_layer::ResourceLedger`（state 与回合结算同拍——可能含回合初回能等微小偏差）；
/// `defense_ready` 恒 false（无合法集上下文，不猜）。达成代价 = 达成时资源存量
/// （消费方以「开局比」或直接读 my_energy / my_lives 聚合）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct GoalCostEvidenceRow {
    pub goal: String,
    pub turn: u32,
    pub ledger: crate::goal_layer::ResourceLedger,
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

/// 组内待执行动作（`Or`：任选其一即整组完成；`All`：逐条全部执行；`Seq`：单动作顺序节点）。
struct GroupRuntime {
    relation: ActionJoin,
    actions: Vec<AuthoredAction>,
    /// 尚未处理（未发出/未跳过）的动作下标。
    remaining: Vec<usize>,
}

/// 一条做法（主做法或 routes 条目）的运行时进度。
struct BranchRuntime {
    member: Option<AuthoredMember>,
    groups: Vec<GroupRuntime>,
    group_idx: usize,
}

impl BranchRuntime {
    fn is_done(&self) -> bool {
        self.group_idx >= self.groups.len()
    }
}

/// 单步运行时计划：主做法 + 并列做法（按 routeRelation 归并为 or/all 分支）。
struct StepRuntime {
    step_idx: usize,
    all_required: bool,
    branches: Vec<BranchRuntime>,
    /// `All`：当前分支游标（顺序处理所有分支）；`Or`：命中的分支（None = 尚未命中，按序尝试）。
    active_branch: Option<usize>,
}

/// 动作关系分组（与 Web `groupGamescriptActions` 同口径：连续同 join 成组，组间 Seq）。
fn build_group_runtime(actions: Vec<AuthoredAction>, joins: &[ActionJoin]) -> Vec<GroupRuntime> {
    let mut groups: Vec<GroupRuntime> = Vec::new();
    for (i, action) in actions.into_iter().enumerate() {
        let raw_join = joins.get(i).copied().unwrap_or_default();
        let join = if i == 0 || raw_join == ActionJoin::Invalid {
            ActionJoin::Seq
        } else {
            raw_join
        };
        let mut pending = Some(action);
        if join != ActionJoin::Seq {
            if let Some(prev) = groups.last_mut() {
                let can_merge = (prev.relation == join && prev.relation != ActionJoin::Seq)
                    || (prev.relation == ActionJoin::Seq && prev.actions.len() == 1);
                if can_merge {
                    if prev.relation == ActionJoin::Seq {
                        prev.relation = join;
                    }
                    let moved = pending.take().expect("action pending");
                    let idx = prev.actions.len();
                    prev.actions.push(moved);
                    prev.remaining.push(idx);
                }
            }
        }
        if let Some(action) = pending {
            groups.push(GroupRuntime {
                relation: ActionJoin::Seq,
                actions: vec![action],
                remaining: vec![0],
            });
        }
    }
    groups
}

fn build_step_runtime(step_idx: usize, step: &AuthoredStep) -> StepRuntime {
    let mut branches = Vec::with_capacity(1 + step.routes.len());
    branches.push(BranchRuntime {
        member: step.member,
        groups: build_group_runtime(step.actions.clone(), &step.action_joins),
        group_idx: 0,
    });
    for route in &step.routes {
        branches.push(BranchRuntime {
            // 做法成员独立于主做法（契约：缺省 = 不指定；switch_in 无成员时显式 switch_no_member，
            // 不隐式继承主做法成员，避免作者意图被改写）
            member: route.member,
            groups: build_group_runtime(route.actions.clone(), &route.action_joins),
            group_idx: 0,
        });
    }
    let all_required = step.route_relation == RouteRelation::All;
    StepRuntime {
        step_idx,
        all_required,
        branches,
        active_branch: if all_required { Some(0) } else { None },
    }
}

enum BranchOutcome {
    Emit {
        action: BattleAction,
        skill_id: Option<u64>,
        skill_name: Option<String>,
        kind: &'static str,
    },
    Done,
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
    /// 当前步运行时计划（关系组/并列做法进度；step 切换时重建）。
    step_runtime: Option<StepRuntime>,
    /// Some(原因) = 已永久回退（fail / 步耗尽），后续全走 takeover。
    permanent_takeover: Option<String>,
    // 记录
    action_log: Vec<DecisionRecord>,
    fail_triggers: Vec<FailTrigger>,
    fallback_turns: Vec<FallbackTurn>,
    skipped: Vec<SkipRecord>,
    per_step_emitted: Vec<usize>,
    /// RM-AI-031 资源消耗型达成代价 v2：goal Completed 时资源快照（每 Completed 一条）。
    goal_cost_evidence: Vec<GoalCostEvidenceRow>,
    /// 已入账的 parser transitions 长度（去重游标，避免重复记同一条 Completed）。
    seen_transition_count: usize,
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
            step_runtime: None,
            permanent_takeover: None,
            action_log: Vec::new(),
            fail_triggers: Vec::new(),
            fallback_turns: Vec::new(),
            skipped: Vec::new(),
            per_step_emitted,
            goal_cost_evidence: Vec::new(),
            seen_transition_count: 0,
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
                    // 总动作数 = 主做法 + 各并列做法（旧数据无 routes 时等价于 actions.len）。
                    actions_total: s.actions.len()
                        + s.routes.iter().map(|r| r.actions.len()).sum::<usize>(),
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
            goal_cost_evidence: self.goal_cost_evidence.clone(),
        }
    }

    /// 局末 flush：把残余引擎事件折进 parser（GameOutcome 只带 events、无 state）。
    pub fn flush_final(&mut self, events: &[battle_core::models::battle_event::BattleEvent]) -> usize {
        self.source.flush_final(events)
    }

    /// RM-AI-031 资源消耗型达成代价 v2：把自上次入账以来的新 `Completed` 转移记入
    /// `goal_cost_evidence`（附当时 `ResourceLedger` 快照；幂等游标 `seen_transition_count`）。
    fn record_goal_cost_evidence(&mut self, state: &battle_core::models::battle_state::BattleState, side_idx: usize) {
        let total = self.source.parser().transitions().len();
        if total <= self.seen_transition_count {
            return;
        }
        let ledger = crate::goal_layer::build_resource_ledger(state, side_idx, &[]);
        let fresh: Vec<(String, u32)> = self
            .source
            .parser()
            .transitions()
            .get(self.seen_transition_count..)
            .unwrap_or(&[])
            .iter()
            .filter(|t| matches!(t.kind, battle_core::gamescript::TransitionKind::Completed))
            .map(|t| (t.goal.clone(), t.turn))
            .collect();
        for (goal, turn) in fresh {
            self.goal_cost_evidence.push(GoalCostEvidenceRow {
                goal,
                turn,
                ledger: ledger.clone(),
            });
        }
        self.seen_transition_count = total;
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
        // RM-AI-031 资源消耗型达成代价 v2：新 Completed 转移时抓资源账本快照。
        self.record_goal_cost_evidence(state, side_idx);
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

        // 5. 步内建议动作试发（关系组/并列做法感知：合法即照做；非法记 skipped 试下一条/下一组/下一分支）。
        let mut emitted: Option<BattleAction> = None;
        while self.step_idx < self.skeleton.steps.len() {
            let need_init = self
                .step_runtime
                .as_ref()
                .map(|r| r.step_idx != self.step_idx)
                .unwrap_or(true);
            if need_init {
                let step = &self.skeleton.steps[self.step_idx];
                self.step_runtime = Some(build_step_runtime(self.step_idx, step));
            }
            let mut runtime = self.step_runtime.take().expect("step runtime initialized");
            let step_i = runtime.step_idx;
            let outcome = self.try_emit_from_runtime(
                &mut runtime,
                state,
                side_idx,
                &legal,
                turn,
                &available,
                actor,
            );
            match outcome {
                Some(BranchOutcome::Emit {
                    action: battle_action,
                    skill_id,
                    skill_name,
                    kind,
                }) => {
                    let bucket = action_bucket(state, side_idx, &battle_action, &self.table);
                    if self.per_step_emitted.len() > step_i {
                        self.per_step_emitted[step_i] += 1;
                    }
                    self.action_log.push(DecisionRecord {
                        turn,
                        step_index: Some(step_i),
                        kind,
                        skill_id,
                        skill_name,
                        bucket: Some(bucket),
                        available,
                        actor_instance_id: actor,
                    });
                    self.step_runtime = Some(runtime);
                    emitted = Some(battle_action);
                    break;
                }
                // 该步所有分支/组已处理完（发出或跳过）→ 步进并在同回合继续试下一步。
                None => {
                    self.step_runtime = None;
                    self.step_idx += 1;
                    continue;
                }
                Some(BranchOutcome::Done) => {
                    unreachable!("try_emit_from_runtime 不会返回 Done")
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

    /// 从当前步运行时计划尝试产出一个合法动作（None = 该步全部处理完/跳过完）。
    /// 语义（契约 v1.3 / ADR-482 D4）：
    /// - `Seq`：顺序单动作；
    /// - `Or`：组内任选其一，命中即整组完成；非法项记 skipped 后试同组下一项；
    /// - `All`：组内都要做、不分先后；逐次发出剩余合法项，全部处理完才过组；
    /// - `routes`：`routeRelation=Or` 任选一条做法（命中的分支锁定直到走完）；
    ///   `All` 全部做法都做（按序推进，允许任意顺序）；
    /// - 组/分支内无合法动作时沿用既有"D8 skip 推进"语义（不等待），同回合继续后续组/步。
    fn try_emit_from_runtime(
        &mut self,
        runtime: &mut StepRuntime,
        state: &BattleState,
        side_idx: usize,
        legal: &[BattleAction],
        turn: i32,
        available: &[bool; BUCKET_COUNT],
        actor: i32,
    ) -> Option<BranchOutcome> {
        loop {
            let branch_idx = if runtime.all_required {
                let b = runtime.active_branch.unwrap_or(0);
                if b >= runtime.branches.len() {
                    return None;
                }
                b
            } else if let Some(b) = runtime.active_branch {
                b
            } else {
                match (0..runtime.branches.len()).find(|&b| !runtime.branches[b].is_done()) {
                    Some(b) => b,
                    None => return None,
                }
            };
            let branch_outcome = self.process_branch(
                &mut runtime.branches[branch_idx],
                runtime.step_idx,
                state,
                side_idx,
                legal,
                turn,
                available,
                actor,
            );
            match branch_outcome {
                BranchOutcome::Emit {
                    action,
                    skill_id,
                    skill_name,
                    kind,
                } => {
                    if !runtime.all_required && runtime.active_branch.is_none() {
                        runtime.active_branch = Some(branch_idx);
                    }
                    return Some(BranchOutcome::Emit {
                        action,
                        skill_id,
                        skill_name,
                        kind,
                    });
                }
                BranchOutcome::Done => {
                    if runtime.branches[branch_idx].is_done() {
                        if runtime.all_required {
                            let next = branch_idx + 1;
                            if next >= runtime.branches.len() {
                                runtime.active_branch = Some(next);
                                return None;
                            }
                            runtime.active_branch = Some(next);
                        } else if runtime.active_branch.is_some() {
                            // 已锁定分支走完 → 本步完成（其余并列做法不再执行）
                            return None;
                        }
                        // Or 尚未命中：循环继续找下一个未完成分支
                    }
                }
            }
        }
    }

    /// 处理单条做法分支：顺序推进其关系组，直到产出一个合法动作或整条分支走完。
    #[allow(clippy::too_many_arguments)]
    fn process_branch(
        &mut self,
        branch: &mut BranchRuntime,
        step_idx: usize,
        state: &BattleState,
        side_idx: usize,
        legal: &[BattleAction],
        turn: i32,
        available: &[bool; BUCKET_COUNT],
        actor: i32,
    ) -> BranchOutcome {
        while branch.group_idx < branch.groups.len() {
            let relation = branch.groups[branch.group_idx].relation;
            let remaining = branch.groups[branch.group_idx].remaining.clone();
            if remaining.is_empty() {
                branch.group_idx += 1;
                continue;
            }
            for action_idx in remaining {
                let action = branch.groups[branch.group_idx].actions[action_idx].clone();
                match self.translate(&action, branch.member, state, side_idx, legal) {
                    Translation::Legal(battle_action, skill_id, skill_name) => {
                        let kind = match &action {
                            AuthoredAction::Item { .. } => "resonance_item",
                            AuthoredAction::SwitchIn { .. } => "switch",
                            AuthoredAction::Skill { .. } => "skill",
                        };
                        let group = &mut branch.groups[branch.group_idx];
                        if relation == ActionJoin::All {
                            group.remaining.retain(|&i| i != action_idx);
                        } else {
                            // Seq / Or：命中一条即整组完成
                            group.remaining.clear();
                        }
                        if group.remaining.is_empty() {
                            branch.group_idx += 1;
                        }
                        return BranchOutcome::Emit {
                            action: battle_action,
                            skill_id,
                            skill_name,
                            kind,
                        };
                    }
                    Translation::Skip(reason) => {
                        self.skipped.push(SkipRecord {
                            turn,
                            reason: reason.clone(),
                        });
                        self.action_log.push(DecisionRecord {
                            turn,
                            step_index: Some(step_idx),
                            kind: "skipped",
                            skill_id: None,
                            skill_name: Some(reason),
                            bucket: None,
                            available: *available,
                            actor_instance_id: actor,
                        });
                        let group = &mut branch.groups[branch.group_idx];
                        group.remaining.retain(|&i| i != action_idx);
                        if group.remaining.is_empty() {
                            branch.group_idx += 1;
                        }
                    }
                }
            }
        }
        BranchOutcome::Done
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
        member: Option<AuthoredMember>,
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
                let Some(member) = member else {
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
// S2 首片：gamescript 骨架 → 根层计划先验提示（只作搜索软偏置，不写真值/不限制合法动作）
// ─────────────────────────────────────────────────────────────────────────────

/// 解析 seed 技能表 JSON（`skills.json`）为「协议 id → 技能名」映射（L1-019 单源）。
///
/// 引擎内技能身份 `BattleSkillSpec.id` 取技能名（seed 构建路径），而骨架 `skill.ref`
/// 是协议 id；先验匹配前必须经本映射归一，未命中映射保留原始 id 并在 warnings 留痕。
pub fn skill_name_map_from_json(bytes: &[u8]) -> Result<HashMap<u64, String>, String> {
    let v: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|e| format!("skills.json 解析失败: {e}"))?;
    let arr = v
        .get("skills")
        .and_then(|x| x.as_array())
        .ok_or_else(|| "skills.json 缺 skills 数组".to_string())?;
    let mut out = HashMap::new();
    for s in arr {
        let (Some(id), Some(name)) = (
            s.get("id").and_then(|x| x.as_u64()),
            s.get("name").and_then(|x| x.as_str()),
        ) else {
            continue;
        };
        out.insert(id, name.to_string());
    }
    Ok(out)
}

/// 把 gamescript 骨架投影为根层计划先验提示（S2 剧本先验首片）。
///
/// 当前实现口径（静态骨架动作词表）：
/// - 遍历骨架全部步骤（含 `routes` 并列做法），收集 `skill` / `switch_in` 可映射动作并去重；
/// - `skill.ref` 经 `skill_names`（协议 id → 引擎技能名）归一为 `ref_id`，未命中保留原始
///   协议 id 并记 `skill_ref_unmapped:<id>`（显式，不静默猜测）；
/// - `item`（进化之力族）无根层动作映射，记 `item_action_unmapped:<step>:<branch>:<item>`；
/// - 无任何可映射动作 ⇒ 返回空 actions + `no_prior_actions`（调用方按无先验继续）。
///
/// 只用于根层软偏置（`MctsAgent` 计划先验通道，不写 Q/visits、不限制合法动作）；
/// 当前不做步推进（不依赖对局事件流），后续批次再按观测动作推进到当前步。
pub fn skeleton_plan_prior_hint(
    skeleton: &AuthoredSkeletonEntry,
    skill_names: &HashMap<u64, String>,
) -> PlanPriorHint {
    let mut actions: Vec<PlanPriorAction> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut warnings: Vec<String> = Vec::new();
    for (step_idx, step) in skeleton.steps.iter().enumerate() {
        collect_skeleton_prior_actions(
            &step.actions,
            step_idx,
            "main",
            skill_names,
            &mut actions,
            &mut seen,
            &mut warnings,
        );
        for (ridx, route) in step.routes.iter().enumerate() {
            collect_skeleton_prior_actions(
                &route.actions,
                step_idx,
                &format!("r{ridx}"),
                skill_names,
                &mut actions,
                &mut seen,
                &mut warnings,
            );
        }
    }
    if actions.is_empty() {
        warnings.push("no_prior_actions".to_string());
    }
    PlanPriorHint {
        step_index: 1,
        goal: skeleton.id.clone(),
        actions,
        warnings,
        // 骨架臂静态全步投影：confidence 硬编码 1.0（ADR-591 D2 §3——步进/偏离抑制
        // 随骨架臂对齐批接入；低置信回退计数在 advisor_eval 侧观察）。
        confidence: 1.0,
    }
}

fn collect_skeleton_prior_actions(
    actions: &[AuthoredAction],
    step_idx: usize,
    branch: &str,
    skill_names: &HashMap<u64, String>,
    out: &mut Vec<PlanPriorAction>,
    seen: &mut HashSet<(String, String)>,
    warnings: &mut Vec<String>,
) {
    for action in actions {
        match action {
            AuthoredAction::Skill { skill_ref } => {
                let mapped = skill_names.get(skill_ref).cloned();
                let ref_id = mapped
                    .clone()
                    .unwrap_or_else(|| skill_ref.to_string());
                if mapped.is_none() {
                    let w = format!("skill_ref_unmapped:{skill_ref}");
                    if !warnings.contains(&w) {
                        warnings.push(w);
                    }
                }
                let key = ("skill".to_string(), ref_id.clone());
                if seen.insert(key) {
                    out.push(PlanPriorAction {
                        kind: "skill".to_string(),
                        ref_id: Some(ref_id.clone()),
                        label: format!("技能「{}」", mapped.unwrap_or(ref_id)),
                    });
                }
            }
            AuthoredAction::SwitchIn => {
                let key = ("switch_in".to_string(), String::new());
                if seen.insert(key) {
                    out.push(PlanPriorAction {
                        kind: "switch_in".to_string(),
                        ref_id: None,
                        label: "换上".to_string(),
                    });
                }
            }
            AuthoredAction::Item { item } => {
                let w = format!("item_action_unmapped:{}:{branch}:{item}", step_idx + 1);
                if !warnings.contains(&w) {
                    warnings.push(w);
                }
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
                        priority: 0,
                        goal_type: String::new(),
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
            action_joins: Vec::new(),
            routes: Vec::new(),
            route_relation: RouteRelation::Or,
        }
    }

    fn step_with_joins(
        goal: &str,
        actions: Vec<AuthoredAction>,
        action_joins: Vec<ActionJoin>,
    ) -> AuthoredStep {
        AuthoredStep {
            action_joins,
            ..step(goal, actions)
        }
    }

    fn step_with_routes(
        goal: &str,
        member: Option<AuthoredMember>,
        actions: Vec<AuthoredAction>,
        routes: Vec<AuthoredRoute>,
        route_relation: RouteRelation,
    ) -> AuthoredStep {
        AuthoredStep {
            goal: goal.into(),
            member,
            actions,
            note: None,
            action_joins: Vec::new(),
            routes,
            route_relation,
        }
    }

    fn route(label: &str, actions: Vec<AuthoredAction>) -> AuthoredRoute {
        AuthoredRoute {
            label: Some(label.to_string()),
            member: None,
            actions,
            action_joins: Vec::new(),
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

    fn to_card_action(action: AuthoredAction) -> TeamCardAction {
        match action {
            AuthoredAction::Skill { skill_ref } => TeamCardAction::Skill {
                skill_ref,
                join: ActionJoin::Seq,
            },
            AuthoredAction::Item { item } => TeamCardAction::Item {
                item,
                join: ActionJoin::Seq,
            },
            AuthoredAction::SwitchIn => TeamCardAction::SwitchIn {
                join: ActionJoin::Seq,
            },
        }
    }

    fn card_step(
        goal: &str,
        member: Option<TeamCardMember>,
        actions: Vec<AuthoredAction>,
    ) -> TeamCardStep {
        TeamCardStep {
            goal: goal.into(),
            member,
            actions: actions.into_iter().map(to_card_action).collect(),
            note: None,
            routes: Vec::new(),
            route_relation: None,
            alts: Vec::new(),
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
                    action_joins: vec![ActionJoin::Seq],
                    routes: vec![],
                    route_relation: RouteRelation::Or,
                },
                AuthoredStep {
                    goal: "goal_b".into(),
                    member: Some(AuthoredMember {
                        family_id: 392,
                        form_id: 612,
                    }),
                    actions: vec![AuthoredAction::Skill { skill_ref: 7090370 }],
                    note: None,
                    action_joins: vec![ActionJoin::Seq],
                    routes: vec![],
                    route_relation: RouteRelation::Or,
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
                        actions: s.actions.clone().into_iter().map(to_card_action).collect(),
                        note: s.note.clone(),
                        routes: Vec::new(),
                        route_relation: None,
                        alts: Vec::new(),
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
            priority: 0,
            goal_type: String::new(),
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

    /// v1.3 队卡→骨架：join/routes/routeRelation 透传；非法组关系归一 + 显式 warning；
    /// 旧 alts 文本不执行、显式 warning（L1-019）。
    #[test]
    fn team_card_v13_relations_and_routes_adapter() {
        let vocab = seed_vocab();
        let card: TeamCardFile = serde_json::from_value(json!({
            "id": "card_rel",
            "name": "关系适配",
            "fingerprint": [1],
            "member_forms": {"144": 285},
            "gamescript": {
                "schema": "team_gamescript/v1",
                "steps": [{
                    "goal": "goal_a",
                    "member": {"family_id": 144},
                    "actions": [
                        {"type": "skill", "ref": 7090370},
                        {"type": "skill", "ref": 7090110, "join": "or"},
                        {"type": "skill", "ref": 1, "join": "all"}
                    ],
                    "routes": [
                        {
                            "label": "备用",
                            "member": {"family_id": 392, "form_id": 612},
                            "actions": [{"type": "skill", "ref": 7090370, "join": "or"}],
                            "note": "要点"
                        },
                        {"label": "文字做法"}
                    ],
                    "routeRelation": "all",
                    "alts": ["旧文字并列"]
                }]
            }
        }))
        .expect("队卡 JSON 应可解析");
        let conv = skeleton_from_team_card(&card, &vocab).expect("适配成功");
        let step = &conv.skeleton.steps[0];
        assert_eq!(
            step.member,
            Some(AuthoredMember {
                family_id: 144,
                form_id: 285
            })
        );
        assert_eq!(
            step.action_joins,
            vec![ActionJoin::Seq, ActionJoin::Or, ActionJoin::Seq],
            "or 组中混 all 归一为 seq"
        );
        assert!(
            conv.warnings
                .iter()
                .any(|w| w == "action_join_normalized:0:main:2:mixed"),
            "混合关系应显式 warning: {:?}",
            conv.warnings
        );
        assert_eq!(step.routes.len(), 2);
        assert_eq!(step.routes[0].label.as_deref(), Some("备用"));
        assert_eq!(
            step.routes[0].member,
            Some(AuthoredMember {
                family_id: 392,
                form_id: 612
            })
        );
        assert_eq!(step.routes[0].actions.len(), 1);
        assert_eq!(
            step.routes[0].action_joins,
            vec![ActionJoin::Seq],
            "做法首个动作的非 seq 关系归一为 seq"
        );
        assert_eq!(step.route_relation, RouteRelation::All);
        assert!(
            conv.warnings.iter().any(|w| w == "legacy_alt_text_ignored:0:1"),
            "旧 alts 文本显式登记不可执行: {:?}",
            conv.warnings
        );
    }

    /// Or 组：任选其一命中即整组完成（不会继续执行同组其它动作）。
    #[test]
    fn agent_or_group_emits_one_option_and_completes_group() {
        let goals = vec![fail_dead_goal("g1")];
        let steps = vec![step_with_joins(
            "g1",
            vec![skill_action(7090370), skill_action(7090110)],
            vec![ActionJoin::Seq, ActionJoin::Or],
        )];
        let mut agent = make_agent(goals, steps, vec![]);
        let mut rng = SimpleRng::from_seed(17);
        let state = empty_state();
        let _ = agent.search(&state, 0, &mut rng);
        let _ = agent.search(&state, 0, &mut rng);
        let names: Vec<&str> = agent
            .decision_log()
            .iter()
            .filter(|r| r.kind == "skill")
            .filter_map(|r| r.skill_name.as_deref())
            .collect();
        assert_eq!(names, vec!["冬至"], "Or 组命中一条即完成，不应再发暴风雪");
    }

    /// All 组：组内动作都要做、不分先后（逐次发出剩余合法项）。
    #[test]
    fn agent_all_group_executes_all_actions() {
        let goals = vec![fail_dead_goal("g1")];
        let steps = vec![step_with_joins(
            "g1",
            vec![skill_action(7090370), skill_action(7090110)],
            vec![ActionJoin::Seq, ActionJoin::All],
        )];
        let mut agent = make_agent(goals, steps, vec![]);
        let mut rng = SimpleRng::from_seed(19);
        let state = empty_state();
        let _ = agent.search(&state, 0, &mut rng);
        let _ = agent.search(&state, 0, &mut rng);
        let names: Vec<&str> = agent
            .decision_log()
            .iter()
            .filter(|r| r.kind == "skill")
            .filter_map(|r| r.skill_name.as_deref())
            .collect();
        assert_eq!(names, vec!["冬至", "暴风雪"], "All 组两个动作都应发出");
    }

    /// routes：Or 命中一条做法后锁定完成；All 则所有做法都执行；总动作数含并列做法。
    #[test]
    fn agent_routes_or_and_all() {
        let goals = vec![fail_dead_goal("g1")];
        let state = empty_state();

        let steps_or = vec![step_with_routes(
            "g1",
            None,
            vec![skill_action(1111111)],
            vec![route("备用", vec![skill_action(7090370)])],
            RouteRelation::Or,
        )];
        let mut agent = make_agent(goals.clone(), steps_or, vec![]);
        let mut rng = SimpleRng::from_seed(23);
        let _ = agent.search(&state, 0, &mut rng);
        let _ = agent.search(&state, 0, &mut rng);
        let names: Vec<&str> = agent
            .decision_log()
            .iter()
            .filter(|r| r.kind == "skill")
            .filter_map(|r| r.skill_name.as_deref())
            .collect();
        assert_eq!(names, vec!["冬至"], "Or 路由命中备用做法后不再执行其它做法");
        assert_eq!(
            agent.annotation().step_progress[0].actions_total, 2,
            "总动作数含并列做法"
        );

        let steps_all = vec![step_with_routes(
            "g1",
            None,
            vec![skill_action(7090370)],
            vec![route("备用", vec![skill_action(7090110)])],
            RouteRelation::All,
        )];
        let mut agent = make_agent(goals, steps_all, vec![]);
        let mut rng = SimpleRng::from_seed(29);
        let _ = agent.search(&state, 0, &mut rng);
        let _ = agent.search(&state, 0, &mut rng);
        let names: Vec<&str> = agent
            .decision_log()
            .iter()
            .filter(|r| r.kind == "skill")
            .filter_map(|r| r.skill_name.as_deref())
            .collect();
        assert_eq!(names, vec!["冬至", "暴风雪"], "All 路由两条做法都应执行");
    }

    /// 非法 join/routeRelation 值容忍：不整卡拒收；显式 warning + 降级 Seq/Or（契约 §3）。
    #[test]
    fn team_card_invalid_relations_tolerated_with_warnings() {
        let vocab = seed_vocab();
        let card: TeamCardFile = serde_json::from_value(json!({
            "id": "c_bad",
            "name": "脏关系",
            "gamescript": {
                "schema": "team_gamescript/v1",
                "steps": [{
                    "goal": "goal_a",
                    "actions": [{"type": "skill", "ref": 1, "join": "mix"}],
                    "routes": [{
                        "actions": [
                            {"type": "skill", "ref": 2},
                            {"type": "skill", "ref": 3, "join": {"bad": true}}
                        ]
                    }],
                    "routeRelation": "xor"
                }]
            }
        }))
        .expect("非法关系值不应导致整卡拒收");
        let conv = skeleton_from_team_card(&card, &vocab).expect("适配成功");
        let step = &conv.skeleton.steps[0];
        assert_eq!(step.action_joins, vec![ActionJoin::Seq]);
        assert_eq!(
            step.routes[0].action_joins,
            vec![ActionJoin::Seq, ActionJoin::Seq]
        );
        assert_eq!(step.route_relation, RouteRelation::Or);
        assert!(
            conv.warnings.iter().any(|w| w == "action_join_invalid:0:main:0"),
            "{:?}",
            conv.warnings
        );
        assert!(
            conv.warnings.iter().any(|w| w == "action_join_invalid:0:r0:1"),
            "{:?}",
            conv.warnings
        );
        assert!(
            conv.warnings.iter().any(|w| w == "route_relation_invalid:0"),
            "{:?}",
            conv.warnings
        );
    }

    /// 覆盖缺口：Or 全非法、All 部分非法、多组连续推进。
    #[test]
    fn agent_or_all_illegal_and_partial_all_and_multi_groups() {
        let goals = vec![fail_dead_goal("g1")];
        let state = empty_state();

        let steps_or_bad = vec![step_with_joins(
            "g1",
            vec![skill_action(1111111), skill_action(2222222)],
            vec![ActionJoin::Seq, ActionJoin::Or],
        )];
        let mut agent = make_agent(goals.clone(), steps_or_bad, vec![]);
        let mut rng = SimpleRng::from_seed(31);
        let _ = agent.search(&state, 0, &mut rng);
        assert!(agent.decision_log().iter().all(|r| r.kind != "skill"));
        let ann = agent.annotation();
        assert!(ann
            .skipped
            .iter()
            .any(|(_, r)| r.starts_with("skill_ref_unresolved:1111111")));
        assert!(ann
            .skipped
            .iter()
            .any(|(_, r)| r.starts_with("skill_ref_unresolved:2222222")));

        let steps_all_partial = vec![step_with_joins(
            "g1",
            vec![skill_action(1111111), skill_action(7090370)],
            vec![ActionJoin::Seq, ActionJoin::All],
        )];
        let mut agent = make_agent(goals.clone(), steps_all_partial, vec![]);
        let mut rng = SimpleRng::from_seed(37);
        let _ = agent.search(&state, 0, &mut rng);
        let names: Vec<&str> = agent
            .decision_log()
            .iter()
            .filter(|r| r.kind == "skill")
            .filter_map(|r| r.skill_name.as_deref())
            .collect();
        assert_eq!(names, vec!["冬至"]);

        let steps_groups = vec![step_with_joins(
            "g1",
            vec![
                skill_action(7090370),
                skill_action(7090110),
                skill_action(7090370),
                skill_action(7090110),
            ],
            vec![
                ActionJoin::Seq,
                ActionJoin::Or,
                ActionJoin::Seq,
                ActionJoin::All,
            ],
        )];
        let mut agent = make_agent(goals, steps_groups, vec![]);
        let mut rng = SimpleRng::from_seed(41);
        for _ in 0..5 {
            let _ = agent.search(&state, 0, &mut rng);
        }
        let names: Vec<&str> = agent
            .decision_log()
            .iter()
            .filter(|r| r.kind == "skill")
            .filter_map(|r| r.skill_name.as_deref())
            .collect();
        assert_eq!(names, vec!["冬至", "冬至", "暴风雪"]);
    }

    /// 做法成员独立（缺省不继承主做法成员）；Or 路由在主做法命中后不再执行其它做法。
    #[test]
    fn route_member_strict_and_main_route_or_excludes_routes() {
        let goals = vec![fail_dead_goal("g1")];
        let state = empty_state();
        let step = step_with_routes(
            "g1",
            Some(AuthoredMember {
                family_id: 144,
                form_id: 285,
            }),
            vec![],
            vec![
                route("无成员", vec![AuthoredAction::SwitchIn]),
                AuthoredRoute {
                    label: Some("有成员".into()),
                    member: Some(AuthoredMember {
                        family_id: 392,
                        form_id: 612,
                    }),
                    actions: vec![AuthoredAction::SwitchIn],
                    action_joins: vec![],
                    note: None,
                },
            ],
            RouteRelation::Or,
        );
        let rt = build_step_runtime(0, &step);
        assert_eq!(
            rt.branches[0].member,
            Some(AuthoredMember {
                family_id: 144,
                form_id: 285
            })
        );
        assert_eq!(rt.branches[1].member, None, "route 缺省成员不继承主做法成员");
        assert_eq!(
            rt.branches[2].member,
            Some(AuthoredMember {
                family_id: 392,
                form_id: 612
            })
        );

        let steps = vec![step_with_routes(
            "g1",
            None,
            vec![skill_action(7090370)],
            vec![route("备用", vec![skill_action(7090110)])],
            RouteRelation::Or,
        )];
        let mut agent = make_agent(goals, steps, vec![]);
        let mut rng = SimpleRng::from_seed(43);
        let _ = agent.search(&state, 0, &mut rng);
        let _ = agent.search(&state, 0, &mut rng);
        let names: Vec<&str> = agent
            .decision_log()
            .iter()
            .filter(|r| r.kind == "skill")
            .filter_map(|r| r.skill_name.as_deref())
            .collect();
        assert_eq!(names, vec!["冬至"], "主做法命中后 Or 路由不再执行其它做法");
    }

    #[test]
    fn mined_skeleton_adapter_parses_ids_and_keeps_warnings_explicit() {
        assert_eq!(parse_mined_skeleton_id("mined_e137_v0"), Some((137, 0)));
        assert_eq!(parse_mined_skeleton_id("mined_e0_v2"), Some((0, 2)));
        assert_eq!(parse_mined_skeleton_id("mined_e137"), None);
        assert_eq!(parse_mined_skeleton_id("mined_ex_v0"), None);
        assert_eq!(parse_mined_skeleton_id("authored_snow_v1"), None);
        assert_eq!(mined_skeleton_id(137, 0), "mined_e137_v0");

        let raw = serde_json::json!({
            "entries": [{
                "fingerprint": [1, 2, 3, 4, 5, 6],
                "provenance": "mined",
                "sample_insufficient": true,
                "support": 1,
                "unresolved_conf": {"x": 1},
                "vocab_version": "2026-12-12.1",
                "variants": [{
                    "goal_seq": "setup_weather->sweep->pivot->stall",
                    "freq": 100.0,
                    "support": 1,
                    "steps": [
                        {
                            "goal": "setup_weather",
                            "member": {"family_id": 144, "form_id": 285},
                            "actions": [
                                {"type": "skill", "ref": 7090370},
                                {"type": "item", "ref": "进化之力"}
                            ]
                        },
                        {
                            "goal": "sweep",
                            "actions": [
                                {"type": "skill", "ref": "bad"},
                                {"type": "switch_in", "ref": {"family_id": 392, "form_id": 612}},
                                {"type": "weird", "ref": 1}
                            ]
                        }
                    ]
                }]
            }]
        });
        let lib: MinedLibrary = serde_json::from_value(raw).expect("mined library fixture");
        let conv = skeleton_from_mined_entry(&lib.entries[0], 137, 0).expect("convert");
        assert_eq!(conv.skeleton.id, "mined_e137_v0");
        assert_eq!(conv.skeleton.provenance, "mined");
        assert_eq!(conv.skeleton.fingerprint, vec![1, 2, 3, 4, 5, 6]);
        assert_eq!(conv.skeleton.steps.len(), 2);
        assert_eq!(conv.skeleton.steps[0].goal, "setup_weather");
        assert_eq!(
            conv.skeleton.steps[0].member,
            Some(AuthoredMember {
                family_id: 144,
                form_id: 285
            })
        );
        assert_eq!(conv.skeleton.steps[0].actions.len(), 2);
        assert!(matches!(
            conv.skeleton.steps[0].actions[0],
            AuthoredAction::Skill { skill_ref: 7090370 }
        ));
        assert!(matches!(
            &conv.skeleton.steps[0].actions[1],
            AuthoredAction::Item { item } if item == "进化之力"
        ));
        // 步 member 缺省时由 switch_in 的 member ref 回填；坏 ref/未知类型只跳过+warning。
        assert_eq!(
            conv.skeleton.steps[1].member,
            Some(AuthoredMember {
                family_id: 392,
                form_id: 612
            })
        );
        assert_eq!(conv.skeleton.steps[1].actions.len(), 1);
        assert!(matches!(
            conv.skeleton.steps[1].actions[0],
            AuthoredAction::SwitchIn
        ));
        for expected in [
            "mined_sample_insufficient",
            "mined_unresolved_conf_present",
            "mined_support_low:1",
            "mined_steps_truncated:4/2",
            "mined_action_ref_mismatch:1:0:skill",
            "mined_action_kind_unknown:1:2:weird",
        ] {
            assert!(
                conv.warnings.iter().any(|w| w == expected),
                "缺 warning {expected}: {:?}",
                conv.warnings
            );
        }
        // 越界 variant 显式 Err，不 panic
        assert!(skeleton_from_mined_entry(&lib.entries[0], 0, 9).is_err());
    }

    /// S2 剧本先验首片：骨架全步可映射动作去重投影为 PlanPriorHint；skill ref 经
    /// 协议 id→技能名归一；item / 未映射 ref 显式 warning，不静默猜测。
    #[test]
    fn skeleton_plan_prior_hint_maps_actions_and_warns_explicitly() {
        let skeleton: AuthoredSkeletonEntry = serde_json::from_value(json!({
            "id": "test_snow_v1",
            "name": "测试骨架",
            "provenance": "authored",
            "vocab_version": "v",
            "fingerprint": [],
            "steps": [
                {
                    "goal": "setup",
                    "actions": [
                        {"type": "item", "ref": "进化之力"},
                        {"type": "skill", "ref": 7090370}
                    ]
                },
                {
                    "goal": "pivot",
                    "actions": [{"type": "switch_in"}]
                },
                {
                    "goal": "sweep",
                    "actions": [
                        {"type": "skill", "ref": 7090110},
                        {"type": "skill", "ref": 7090370}
                    ],
                    "routes": [
                        {"actions": [{"type": "skill", "ref": 9999999}]}
                    ]
                }
            ]
        }))
        .expect("骨架 JSON 反序列化");
        let mut names = HashMap::new();
        names.insert(7090370u64, "冬至".to_string());
        names.insert(7090110u64, "暴风雪".to_string());
        let hint = skeleton_plan_prior_hint(&skeleton, &names);
        assert_eq!(hint.step_index, 1);
        assert_eq!(hint.goal, "test_snow_v1");
        let skills: Vec<String> = hint
            .actions
            .iter()
            .filter(|a| a.kind == "skill")
            .filter_map(|a| a.ref_id.clone())
            .collect();
        assert_eq!(skills, vec!["冬至", "暴风雪", "9999999"]);
        assert_eq!(
            hint.actions.iter().filter(|a| a.kind == "switch_in").count(),
            1,
            "switch_in 去重为一条"
        );
        assert!(
            hint.warnings.iter().any(|w| w.contains("item_action_unmapped")),
            "item 无根层映射须显式留痕: {:?}",
            hint.warnings
        );
        assert!(
            hint.warnings.iter().any(|w| w == "skill_ref_unmapped:9999999"),
            "未映射协议 id 须显式留痕: {:?}",
            hint.warnings
        );

        // 空骨架 ⇒ 空 actions + no_prior_actions（调用方按无先验继续）
        let empty: AuthoredSkeletonEntry = serde_json::from_value(json!({
            "id": "empty",
            "name": "空",
            "provenance": "authored",
            "vocab_version": "v",
            "fingerprint": [],
            "steps": []
        }))
        .unwrap();
        let empty_hint = skeleton_plan_prior_hint(&empty, &names);
        assert!(empty_hint.actions.is_empty());
        assert!(empty_hint.warnings.iter().any(|w| w == "no_prior_actions"));

        // skills.json 解析（协议 id → 技能名）
        let map = skill_name_map_from_json(
            r#"{"skills":[{"id":7090370,"name":"冬至"},{"bad":1}]}"#.as_bytes(),
        )
        .expect("合法 skills.json");
        assert_eq!(map.get(&7090370).map(String::as_str), Some("冬至"));
        assert_eq!(map.len(), 1);
        assert!(skill_name_map_from_json(r#"{"nope":[]}"#.as_bytes()).is_err());
    }
}

