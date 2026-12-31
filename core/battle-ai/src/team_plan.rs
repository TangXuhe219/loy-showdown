//! 我方队卡剧本（`team_gamescript/v1`）→ LLM 计划块（RM-LINEUP-007 B / ADR-475 §7）。
//!
//! ## 实际实现效果
//! - 输入：队伍编辑/开局冻结的 `team_gamescript/v1` 原始 JSON 字符串（与队卡三通道同形）+
//!   当前 `BattleState`（只读我方技能 id → 名称，不读隐藏真值/视觉）；
//! - 输出：结构化 [`TeamPlanBlock`]（步骤/目标/描述/条件/动作/备选做法）与纯文本计划块；
//! - 降级：空串不产块；JSON 损坏 / schema 不符 ⇒ `status=invalid_json|unsupported_schema`
//!   的显式占位块（不猜、不阻断其余上下文，L1-019）；
//! - 条件信任门（契约 §1.2）：仅 `explicit|confirmed` 且 expr 不含 `unresolved` 标可信；
//!   其余标「待确认（不可当事实）」；
//! - 定位：**只是用户意图先验**，不是引擎真值/合法动作；渲染头明示不得据此推算数值或
//!   绕过引擎事实层。
//!
//! 纯函数、无 IO、可脱离平台单测（L1-003 / L2-004）。

use std::collections::{HashMap, HashSet};

use battle_core::models::battle_action::{action_slot, BattleAction};
use battle_core::models::battle_state::BattleState;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 计划块状态（机读；`ok` 之外均为显式降级占位）。
pub const STATUS_OK: &str = "ok";
pub const STATUS_INVALID_JSON: &str = "invalid_json";
pub const STATUS_UNSUPPORTED_SCHEMA: &str = "unsupported_schema";

const MAX_STEPS: usize = 8;
const MAX_ACTIONS: usize = 8;
const MAX_ROUTES: usize = 4;
const MAX_TEXT_CHARS: usize = 300;

/// 我方剧本计划块（LLM 上下文机器可读形态）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TeamPlanBlock {
    /// 来源 schema（取自队卡；非法/缺失时为空串或原值）。
    pub schema: String,
    /// `ok` / `invalid_json` / `unsupported_schema`。
    pub status: String,
    /// 原始步骤数（截断前；`ok` 时用于诊断）。
    #[serde(default)]
    pub steps_total: usize,
    #[serde(default)]
    pub steps: Vec<TeamPlanStep>,
    /// 显式降级/归一提示（不静默）。
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TeamPlanStep {
    /// 1-based 步骤序号。
    pub index: usize,
    /// 原始 goal（自由文本；不猜词表）。
    pub goal: String,
    #[serde(default)]
    pub description: String,
    /// `seq` / `or` / `all`（与上一步关系；缺省 seq）。
    #[serde(default)]
    pub join: String,
    #[serde(default)]
    pub condition: Option<TeamPlanCondition>,
    #[serde(default)]
    pub actions: Vec<TeamPlanAction>,
    #[serde(default)]
    pub routes: Vec<TeamPlanRoute>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TeamPlanRoute {
    #[serde(default)]
    pub description: String,
    /// `seq` / `or` / `all`（与上一个兄弟做法关系；首条相对主做法）。
    #[serde(default)]
    pub join: String,
    #[serde(default)]
    pub condition: Option<TeamPlanCondition>,
    #[serde(default)]
    pub actions: Vec<TeamPlanAction>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TeamPlanAction {
    /// `skill` / `item` / `switch_in` / `unknown`。
    pub kind: String,
    /// 原始 ref（skill 为协议 id；item 为道具名；switch_in 无）。
    #[serde(default)]
    pub ref_id: Option<String>,
    /// 可读标签（技能名已按当前我方精灵技能 id 解析；未命中显式保留 id）。
    pub label: String,
    /// `seq` / `or` / `all`（与上一个动作关系；缺省 seq）。
    #[serde(default)]
    pub join: String,
    #[serde(default)]
    pub condition: Option<TeamPlanCondition>,
}

/// 条件（契约 §1.2 信任门的只读投影）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TeamPlanCondition {
    pub text: String,
    pub status: String,
    /// true 仅当 `status ∈ {explicit, confirmed}` 且 expr 不含 `unresolved`。
    pub trusted: bool,
}

/// 当前计划步的搜索偏置提示（RM-LINEUP-007 B / ADR-475 §4.2）。
///
/// 只是用户意图先验：由当前计划步（主做法 + 备选做法）的可映射动作投影而来，
/// 仅用于搜索根层的软偏置（不写 Q 账、不限制合法动作、不写任何真值字段；
/// L1-019 / ADR-467「只偏置不硬决策」）。条件不可信的动作不进入偏置（显式警告）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PlanPriorHint {
    /// 当前步（1-based，对应 `PlanLineView.current_index`）。
    pub step_index: usize,
    /// 当前步 goal 原文（诊断用）。
    #[serde(default)]
    pub goal: String,
    /// 可进入偏置的动作（仅保留 `skill` / `switch_in`；`item` 等无对应根动作则不启用）。
    #[serde(default)]
    pub actions: Vec<PlanPriorAction>,
    /// 显式降级/跳过说明（不静默）。
    #[serde(default)]
    pub warnings: Vec<String>,
    /// ADR-591 D2：剧本先验置信度（0..=1；`plan_prior_slots` 按此缩放槽位偏置值；
    /// 0 = 完全让位 = 行为逐值等价无先验）。缺省 1.0（旧载荷兼容，行为不变）。
    #[serde(default = "default_plan_prior_confidence")]
    pub confidence: f64,
}

fn default_plan_prior_confidence() -> f64 {
    1.0
}

/// 计划步动作的轻量投影（不含 join / 条件树等展示字段）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanPriorAction {
    /// `skill` / `switch_in`。
    pub kind: String,
    /// 技能协议 id（`skill`；与 `BattleSkillSpec.id` 同空间）。
    #[serde(default)]
    pub ref_id: Option<String>,
    /// 可读标签（仅诊断；不参与匹配）。
    #[serde(default)]
    pub label: String,
}

/// 把 `team_gamescript/v1` 原始 JSON 解析为计划块。
///
/// `state` 仅用于把技能 ref（协议 id）解析成当前我方技能名；不读敌方/隐藏字段。
/// 空串/纯空白 ⇒ `None`（不产块）。任何畸形输入都返回显式降级块，不 panic、不猜。
pub fn parse_team_plan(raw: &str, state: Option<&BattleState>) -> Option<TeamPlanBlock> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(_) => {
            return Some(TeamPlanBlock {
                schema: String::new(),
                status: STATUS_INVALID_JSON.to_string(),
                steps_total: 0,
                steps: Vec::new(),
                warnings: vec!["json_parse_failed".to_string()],
            })
        }
    };
    let Some(obj) = parsed.as_object() else {
        return Some(TeamPlanBlock {
            schema: String::new(),
            status: STATUS_INVALID_JSON.to_string(),
            steps_total: 0,
            steps: Vec::new(),
            warnings: vec!["root_not_object".to_string()],
        });
    };
    let schema = obj
        .get("schema")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if schema != "team_gamescript/v1" {
        return Some(TeamPlanBlock {
            schema,
            status: STATUS_UNSUPPORTED_SCHEMA.to_string(),
            steps_total: 0,
            steps: Vec::new(),
            warnings: vec!["schema_not_team_gamescript_v1".to_string()],
        });
    }
    let mut warnings = Vec::new();
    let raw_steps = obj.get("steps").and_then(Value::as_array);
    let steps_total = raw_steps.map(Vec::len).unwrap_or(0);
    let mut steps = Vec::new();
    if let Some(raw_steps) = raw_steps {
        if raw_steps.len() > MAX_STEPS {
            warnings.push(format!("steps_truncated:{}", raw_steps.len()));
        }
        for (idx, raw_step) in raw_steps.iter().take(MAX_STEPS).enumerate() {
            steps.push(parse_step(idx + 1, raw_step, state, &mut warnings));
        }
    } else {
        warnings.push("steps_missing_or_not_array".to_string());
    }
    Some(TeamPlanBlock {
        schema,
        status: STATUS_OK.to_string(),
        steps_total,
        steps,
        warnings,
    })
}

fn parse_step(
    index: usize,
    raw: &Value,
    state: Option<&BattleState>,
    warnings: &mut Vec<String>,
) -> TeamPlanStep {
    let Some(obj) = raw.as_object() else {
        warnings.push(format!("step_not_object:{index}"));
        return TeamPlanStep {
            index,
            goal: String::new(),
            description: String::new(),
            join: "seq".to_string(),
            condition: None,
            actions: Vec::new(),
            routes: Vec::new(),
        };
    };
    let goal = text_of(obj.get("goal"), MAX_TEXT_CHARS);
    let description = text_of(obj.get("description"), MAX_TEXT_CHARS);
    let join = join_of(obj.get("join"), "seq", warnings, &format!("step_join:{index}"));
    let condition = parse_condition(obj.get("when"), warnings, &format!("step_when:{index}"));
    let actions = parse_actions(obj.get("actions"), state, warnings, &format!("step_actions:{index}"));
    let routes = parse_routes(obj, state, warnings, &format!("step_routes:{index}"));
    TeamPlanStep {
        index,
        goal,
        description,
        join,
        condition,
        actions,
        routes,
    }
}

fn parse_routes(
    step_obj: &serde_json::Map<String, Value>,
    state: Option<&BattleState>,
    warnings: &mut Vec<String>,
    prefix: &str,
) -> Vec<TeamPlanRoute> {
    let Some(routes) = step_obj.get("routes").and_then(Value::as_array) else {
        return Vec::new();
    };
    if routes.len() > MAX_ROUTES {
        warnings.push(format!("{prefix}:truncated:{}", routes.len()));
    }
    // 契约 §1.1：routes 全部无显式 join 时回退 routeRelation（缺省 or）；
    // 任一显式 join 存在即进入显式模式，其余缺省按 seq。
    let has_explicit_route_join = routes.iter().any(|r| {
        r.as_object()
            .and_then(|o| o.get("join"))
            .is_some_and(|j| !j.is_null())
    });
    let fallback_join = if has_explicit_route_join {
        "seq"
    } else {
        step_obj
            .get("routeRelation")
            .and_then(Value::as_str)
            .filter(|s| matches!(*s, "or" | "all"))
            .unwrap_or("or")
    };
    routes
        .iter()
        .take(MAX_ROUTES)
        .enumerate()
        .map(|(i, raw)| {
            let Some(obj) = raw.as_object() else {
                warnings.push(format!("{prefix}:not_object:{i}"));
                return TeamPlanRoute {
                    description: String::new(),
                    join: fallback_join.to_string(),
                    condition: None,
                    actions: Vec::new(),
                };
            };
            TeamPlanRoute {
                description: text_of(obj.get("description"), MAX_TEXT_CHARS),
                join: join_of(obj.get("join"), fallback_join, warnings, &format!("{prefix}:join:{i}")),
                condition: parse_condition(obj.get("when"), warnings, &format!("{prefix}:when:{i}")),
                actions: parse_actions(
                    obj.get("actions"),
                    state,
                    warnings,
                    &format!("{prefix}:actions:{i}"),
                ),
            }
        })
        .collect()
}

fn parse_actions(
    raw: Option<&Value>,
    state: Option<&BattleState>,
    warnings: &mut Vec<String>,
    prefix: &str,
) -> Vec<TeamPlanAction> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    if arr.len() > MAX_ACTIONS {
        warnings.push(format!("{prefix}:truncated:{}", arr.len()));
    }
    arr.iter()
        .take(MAX_ACTIONS)
        .enumerate()
        .map(|(i, raw_action)| {
            let Some(obj) = raw_action.as_object() else {
                warnings.push(format!("{prefix}:action_not_object:{i}"));
                return TeamPlanAction {
                    kind: "unknown".to_string(),
                    ref_id: None,
                    label: "未知动作".to_string(),
                    join: "seq".to_string(),
                    condition: None,
                };
            };
            let kind = obj
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            let ref_id = match obj.get("ref") {
                Some(Value::String(s)) => Some(s.trim().to_string()),
                Some(Value::Number(n)) => Some(n.to_string()),
                _ => None,
            };
            let label = action_label(&kind, ref_id.as_deref(), state);
            TeamPlanAction {
                kind,
                ref_id,
                label,
                join: join_of(obj.get("join"), "seq", warnings, &format!("{prefix}:join:{i}")),
                condition: parse_condition(obj.get("when"), warnings, &format!("{prefix}:when:{i}")),
            }
        })
        .collect()
}

fn parse_condition(
    raw: Option<&Value>,
    warnings: &mut Vec<String>,
    prefix: &str,
) -> Option<TeamPlanCondition> {
    let Some(v) = raw else {
        return None;
    };
    if v.is_null() {
        return None;
    }
    let Some(obj) = v.as_object() else {
        warnings.push(format!("{prefix}:not_object"));
        return Some(TeamPlanCondition {
            text: sanitize_text(&format!("{v}"), MAX_TEXT_CHARS),
            status: "unresolved".to_string(),
            trusted: false,
        });
    };
    let text = text_of(obj.get("text"), MAX_TEXT_CHARS);
    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("unresolved")
        .trim()
        .to_string();
    let expr = obj.get("expr");
    let expr_unresolved = match expr {
        Some(e) => expr_has_unresolved(e),
        None => true,
    };
    let trusted = matches!(status.as_str(), "explicit" | "confirmed") && !expr_unresolved;
    if text.is_empty() && !trusted {
        return None;
    }
    Some(TeamPlanCondition {
        text,
        status,
        trusted,
    })
}

fn expr_has_unresolved(v: &Value) -> bool {
    match v {
        Value::Object(map) => {
            if map.get("kind").and_then(Value::as_str) == Some("unresolved") {
                return true;
            }
            map.values().any(expr_has_unresolved)
        }
        Value::Array(items) => items.iter().any(expr_has_unresolved),
        _ => false,
    }
}

fn join_of(
    raw: Option<&Value>,
    default: &str,
    warnings: &mut Vec<String>,
    prefix: &str,
) -> String {
    let Some(v) = raw else {
        return default.to_string();
    };
    match v.as_str() {
        Some(s @ ("seq" | "or" | "all")) => s.to_string(),
        Some(other) => {
            warnings.push(format!("{prefix}:invalid:{other}"));
            default.to_string()
        }
        None => {
            warnings.push(format!("{prefix}:not_string"));
            default.to_string()
        }
    }
}

fn action_label(kind: &str, ref_id: Option<&str>, state: Option<&BattleState>) -> String {
    match kind {
        "skill" => {
            let Some(raw) = ref_id else {
                return "技能（未填 ref）".to_string();
            };
            if let Some(name) = resolve_skill_name(raw, state) {
                return format!("技能「{name}」");
            }
            format!("技能 id:{raw}")
        }
        "item" => {
            let Some(raw) = ref_id else {
                return "道具（未填名称）".to_string();
            };
            format!("道具「{raw}」")
        }
        "switch_in" => "换上（步骤指定成员）".to_string(),
        other => format!("未识别动作类型:{other}"),
    }
}

fn resolve_skill_name(raw: &str, state: Option<&BattleState>) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    if matches!(raw, "7000010" | "7000030") {
        return Some("聚能".to_string());
    }
    let state = state?;
    let side = state.sides.first()?;
    for pet in &side.pets {
        for skill in pet
            .spec
            .skills
            .iter()
            .chain(pet.spec.skill_pool.iter())
        {
            if skill.id.trim() == raw && !skill.name.trim().is_empty() {
                return Some(skill.name.trim().to_string());
            }
        }
    }
    None
}

fn text_of(raw: Option<&Value>, max_chars: usize) -> String {
    let Some(v) = raw else {
        return String::new();
    };
    let Some(s) = v.as_str() else {
        return String::new();
    };
    sanitize_text(s, max_chars)
}

/// 单行化 + 折叠空白 + 字符上限（防多行内容破坏计划块结构）。
fn sanitize_text(s: &str, max_chars: usize) -> String {
    let collapsed: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let mut out: String = collapsed.chars().take(max_chars).collect();
        out.push('…');
        out
    }
}

/// 渲染为 LLM 用户消息中的计划块（纯文本；确定性）。
pub fn render_plan_section(plan: &TeamPlanBlock) -> String {
    let mut lines = vec![
        "【我方剧本计划（用户手写队卡）】".to_string(),
        "（来源：team_gamescript/v1；仅作用户意图先验，非引擎真值/合法动作；\
不得据此推算数值或绕过引擎事实层；标注「待确认」的条件不得当作事实）"
            .to_string(),
    ];
    if plan.status != STATUS_OK {
        lines.push(format!(
            "· 未载入（status={}；{}）——本块不提供计划内容，不猜",
            plan.status,
            if plan.warnings.is_empty() {
                "无更多细节".to_string()
            } else {
                plan.warnings.join("、")
            }
        ));
        return lines.join("\n");
    }
    if plan.steps.is_empty() {
        lines.push("· 步骤为空（剧本卡未填写有效步骤）".to_string());
        return lines.join("\n");
    }
    for step in &plan.steps {
        let goal = if step.goal.is_empty() { "未命名目标" } else { &step.goal };
        let rel = join_label(&step.join);
        lines.push(format!("· 步骤{} [{}]（与上一步关系：{rel}）", step.index, goal));
        if !step.description.is_empty() {
            lines.push(format!("  - 说明：{}", step.description));
        }
        if let Some(cond) = &step.condition {
            lines.push(format!("  - 条件：{}", render_condition(cond)));
        }
        if !step.actions.is_empty() {
            lines.push(format!("  - 动作（主做法）：{}", render_actions(&step.actions)));
        }
        for (i, route) in step.routes.iter().enumerate() {
            let desc = if route.description.is_empty() {
                "未命名做法".to_string()
            } else {
                route.description.clone()
            };
            let rel = join_label(&route.join);
            let mut bits = vec![format!("备选做法{}「{}」（关系：{rel}）", i + 1, desc)];
            if let Some(cond) = &route.condition {
                bits.push(format!("条件：{}", render_condition(cond)));
            }
            if !route.actions.is_empty() {
                bits.push(format!("动作：{}", render_actions(&route.actions)));
            }
            lines.push(format!("  - {}", bits.join("；")));
        }
    }
    lines.join("\n")
}

fn render_condition(cond: &TeamPlanCondition) -> String {
    if cond.trusted {
        format!("{}（{}，可信条件）", cond.text, cond.status)
    } else {
        format!(
            "{}（{}，待确认·不可当事实）",
            if cond.text.is_empty() { "未填写条件文本" } else { &cond.text },
            cond.status
        )
    }
}

fn render_actions(actions: &[TeamPlanAction]) -> String {
    actions
        .iter()
        .enumerate()
        .map(|(i, a)| {
            let rel = if i == 0 {
                String::new()
            } else {
                format!("（关系：{}）", join_label(&a.join))
            };
            let cond = a
                .condition
                .as_ref()
                .map(|c| format!("，条件：{}", render_condition(c)))
                .unwrap_or_default();
            format!("{}{}{}", a.label, rel, cond)
        })
        .collect::<Vec<_>>()
        .join("；")
}

fn join_label(join: &str) -> &'static str {
    match join {
        "or" => "或",
        "all" => "和（都要做）",
        _ => "然后",
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 计划线视图（RM-LINEUP-007 B · UI 展示 / 偏离提示）
// ─────────────────────────────────────────────────────────────────────────────

/// 一条我方已观测动作（主窗从协议回合账本投影；只用于计划线进度匹配，不写回任何真值）。
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct ObservedPlanAction {
    /// 协议行类型（`skill` / `switch` / `magic` / `trait` …）。
    #[serde(default)]
    pub kind: String,
    /// 协议行文（显示用；不参与除 item 文本外的数值判定）。
    #[serde(default)]
    pub text: String,
    /// 结构化技能 id（skill 行；与 plan action `ref` 同空间，优先据此匹配）。
    #[serde(default, alias = "skillId")]
    pub skill_id: Option<u64>,
    /// 换人目标名（switch 行，可选）。
    #[serde(default, alias = "switchToName")]
    pub switch_to_name: Option<String>,
}

/// 计划线单步状态视图（`done` / `current` / `deviated` / `todo`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanLineStepView {
    /// 1-based 步骤号。
    pub index: usize,
    /// 短标签（goal 词表中文名，未知回退原文；≤10 字）。
    pub label: String,
    /// `done` / `current` / `deviated` / `todo`。
    pub state: String,
}

/// 偏离提示（实际动作 vs 当前计划步）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanLineDeviationView {
    /// 当前计划步（1-based）。
    pub step_index: usize,
    /// 计划期望（短文本，≤28 字）。
    pub expected: String,
    /// 实际动作行（短文本，≤40 字）。
    pub actual: String,
}

/// 我方计划线视图（浮窗只渲染；不含任何引擎数值）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanLineView {
    /// `ok` / `invalid_json` / `unsupported_schema`。
    pub status: String,
    pub total: usize,
    /// 当前步（1-based；null = 已完成或无步骤）。
    pub current_index: Option<usize>,
    pub current_label: Option<String>,
    /// 当前步一行说明（description 截断；≤56 字）。
    pub current_detail: Option<String>,
    /// 全部步骤已走完。
    pub completed: bool,
    pub steps: Vec<PlanLineStepView>,
    /// 最近一次偏离提示（若后续回到当前步会自动清除）。
    pub deviation: Option<PlanLineDeviationView>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// 构造计划线视图：解析剧本 + 按观测动作推进当前步 / 标记偏离。
///
/// 匹配规则（保持保守、可解释，不猜词表外语义）：
/// - `skill`：优先 `skill_id == ref`；其次 `ref` 字面量出现在动作行文；
/// - `item`：道具名出现在动作行文；
/// - `switch_in`：任意我方换人行（成员名解析暂不在本函数内做）；
/// - 未匹配且动作属于 `skill|switch|magic` ⇒ 记录一次偏离（不推进当前步）；
///   `trait`/`faint`/`buff` 等自动行不触发偏离（避免噪声）。
/// - 空串/无步骤 ⇒ `None`（UI 不渲染）；解析失败返回显式降级 status。
pub fn plan_line_view(raw: &str, observed: &[ObservedPlanAction]) -> Option<PlanLineView> {
    let block = parse_team_plan(raw, None)?;
    if block.status != STATUS_OK {
        return Some(PlanLineView {
            status: block.status,
            total: 0,
            current_index: None,
            current_label: None,
            current_detail: None,
            completed: false,
            steps: Vec::new(),
            deviation: None,
            warnings: block.warnings,
        });
    }
    let total = block.steps.len();
    if total == 0 {
        return Some(PlanLineView {
            status: STATUS_OK.to_string(),
            total: 0,
            current_index: None,
            current_label: None,
            current_detail: None,
            completed: false,
            steps: Vec::new(),
            deviation: None,
            warnings: block.warnings,
        });
    }

    let (current, deviation) = advance_plan_cursor(&block, observed);

    let completed = current >= total;
    let steps = block
        .steps
        .iter()
        .enumerate()
        .map(|(i, step)| {
            let state = if i < current {
                "done"
            } else if i == current && !completed {
                if deviation.is_some() {
                    "deviated"
                } else {
                    "current"
                }
            } else {
                "todo"
            };
            PlanLineStepView {
                index: i + 1,
                label: sanitize_text(&goal_label(&step.goal), 10),
                state: state.to_string(),
            }
        })
        .collect();
    let current_step = if completed {
        None
    } else {
        block.steps.get(current)
    };
    let (current_index, current_label, current_detail) = match current_step {
        Some(step) => {
            let detail = if step.description.is_empty() {
                step_expected_label(step)
            } else {
                sanitize_text(&step.description, 56)
            };
            (
                Some(current + 1),
                Some(sanitize_text(&goal_label(&step.goal), 10)),
                Some(detail),
            )
        }
        None => (None, None, None),
    };

    Some(PlanLineView {
        status: STATUS_OK.to_string(),
        total,
        current_index,
        current_label,
        current_detail,
        completed,
        steps,
        deviation: if completed { None } else { deviation },
        warnings: block.warnings,
    })
}

/// 计划线推进的共享状态机（`plan_line_view` 与 `plan_prior_hint` 单源，避免两处分叉）。
fn advance_plan_cursor(
    block: &TeamPlanBlock,
    observed: &[ObservedPlanAction],
) -> (usize, Option<PlanLineDeviationView>) {
    let total = block.steps.len();
    let mut current = 0usize;
    let mut deviation: Option<PlanLineDeviationView> = None;
    for act in observed {
        if current >= total {
            break;
        }
        let step = &block.steps[current];
        if action_matches_step(step, act) {
            current += 1;
            deviation = None;
            continue;
        }
        if is_significant_plan_action(act) && step_has_plan_actions(step) {
            deviation = Some(PlanLineDeviationView {
                step_index: current + 1,
                expected: step_expected_label(step),
                actual: sanitize_text(&act.text, 40),
            });
        }
    }
    (current, deviation)
}

/// 从当前计划步提取搜索先验提示（`team_gamescript/v1` + 观测动作）。
///
/// 返回 `None`：无剧本 / 解析失败 / 步骤为空 / 已完成 / 当前步偏离中（偏离时不与用户
/// 实际动作对着干；重新回到当前步后自动恢复）。返回 `Some` 时动作可能为空（例如当前
/// 步只有 item/未知动作或条件不可信）——调用方按无偏置继续，并可从 `warnings` 留痕。
pub fn plan_prior_hint(raw: &str, observed: &[ObservedPlanAction]) -> Option<PlanPriorHint> {
    plan_prior_hint_with_evidence(raw, observed, &ScriptConfidenceEvidence::default())
}

/// [`plan_prior_hint`] 的证据显式版（RM-AI-031：里程碑 Completed/Lost 实时计数由
/// 调用方从 `GamescriptParser::transitions` 组装；`condition_contradicted` 批后接
/// TeamBelief，现调用方显式 false）。
pub fn plan_prior_hint_with_evidence(
    raw: &str,
    observed: &[ObservedPlanAction],
    evidence: &ScriptConfidenceEvidence,
) -> Option<PlanPriorHint> {
    let block = parse_team_plan(raw, None)?;
    if block.status != STATUS_OK || block.steps.is_empty() {
        return None;
    }
    let (current, deviation) = advance_plan_cursor(&block, observed);
    if current >= block.steps.len() || deviation.is_some() {
        return None;
    }
    let step = &block.steps[current];
    let mut warnings = Vec::new();
    let mut actions = Vec::new();
    if step.condition.as_ref().is_some_and(|c| !c.trusted) {
        warnings.push("step_condition_untrusted".to_string());
    } else {
        for action in &step.actions {
            collect_prior_action(action, &mut actions, &mut warnings);
        }
        for (idx, route) in step.routes.iter().enumerate() {
            if route.condition.as_ref().is_some_and(|c| !c.trusted) {
                warnings.push(format!("route_condition_untrusted:{idx}"));
                continue;
            }
            for action in &route.actions {
                collect_prior_action(action, &mut actions, &mut warnings);
            }
        }
    }
    if actions.is_empty() && warnings.is_empty() {
        warnings.push("no_prior_actions".to_string());
    }
    let confidence = script_confidence(raw, observed, evidence)
        .map(|c| c.value)
        .unwrap_or(1.0);
    Some(PlanPriorHint {
        step_index: current + 1,
        goal: step.goal.clone(),
        actions,
        warnings,
        confidence,
    })
}

fn collect_prior_action(
    action: &TeamPlanAction,
    actions: &mut Vec<PlanPriorAction>,
    warnings: &mut Vec<String>,
) {
    if action.condition.as_ref().is_some_and(|c| !c.trusted) {
        warnings.push(format!("action_condition_untrusted:{}", action.kind));
        return;
    }
    match action.kind.as_str() {
        "skill" => {
            let ref_id = action.ref_id.as_deref().map(str::trim).unwrap_or("");
            if ref_id.is_empty() {
                warnings.push("skill_ref_missing".to_string());
                return;
            }
            actions.push(PlanPriorAction {
                kind: "skill".to_string(),
                ref_id: Some(ref_id.to_string()),
                label: action.label.clone(),
            });
        }
        "switch_in" => actions.push(PlanPriorAction {
            kind: "switch_in".to_string(),
            ref_id: None,
            label: action.label.clone(),
        }),
        "item" | "unknown" => {}
        other => warnings.push(format!("action_kind_unmapped:{other}")),
    }
}

/// 把计划先验提示映射到当前合法根动作的槽位偏置表（`slot → 1.0`；空表 = 不偏置）。
///
/// 匹配口径保持保守、可解释：
/// - `skill`：按协议 id 精确匹配当前出战宠 `runtime_skills()` 的 id（`7000010/7000030`
///   按「聚能」名匹配；与 `resolve_skill_name` 同口径）；命中技能的全部合法变体
///   （共鸣/明暗分支）都获得偏置；
/// - `switch_in`：所有合法换人动作获得偏置（队卡步骤成员目标不参与——现契约 switch_in
///   无 ref，不猜成员）；
/// - `Wait` 等无槽位动作不偏置（不造槽位，L1-019）。
pub fn plan_prior_slots(
    state: &BattleState,
    side: usize,
    root_actions: &[BattleAction],
    hint: &PlanPriorHint,
) -> HashMap<u16, f64> {
    let mut slots = HashMap::new();
    // ADR-591 D2：confidence 缩放（模板 bounded_exploit 的 λ=min(…,confidence) 同型）。
    // ≤0 / 非有限 ⇒ 空表 ⇒ 无槽位 ⇒ 行为逐值等价无先验；缺省 1.0 = 旧载荷行为不变。
    let scaled = if hint.confidence.is_finite() {
        hint.confidence.clamp(0.0, 1.0)
    } else {
        1.0
    };
    if scaled <= 0.0 {
        return slots;
    }
    let Some(side_state) = state.sides.get(side) else {
        return slots;
    };
    if root_actions.is_empty() {
        return slots;
    }
    let runtime = side_state.current_pet().runtime_skills();
    let mut wanted_skills: HashSet<usize> = HashSet::new();
    let mut want_switch = false;
    for action in &hint.actions {
        match action.kind.as_str() {
            "skill" => {
                let Some(raw) = action
                    .ref_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let name_override = match raw {
                    "7000010" | "7000030" => Some("聚能"),
                    _ => None,
                };
                for (idx, skill) in runtime.iter().enumerate() {
                    if skill.id.trim() == raw
                        || name_override.is_some_and(|name| skill.name.trim() == name)
                    {
                        wanted_skills.insert(idx);
                    }
                }
            }
            "switch_in" => want_switch = true,
            _ => {}
        }
    }
    for action in root_actions {
        let matched = match action {
            BattleAction::UseSkill { skill_index, .. } => wanted_skills.contains(skill_index),
            BattleAction::SwitchPet { .. } => want_switch,
            _ => false,
        };
        if matched {
            if let Some(slot) = action_slot(action) {
                slots.insert(slot, scaled);
            }
        }
    }
    slots
}

// ═══════════════════════════════════════════════════════════════════════════
// ADR-591 D2 / goal_layer/v1 最小 Rust 首片：剧本先验置信度与确定性重规划建议
//
// 为什么：剧本可能是错的/不是最优——ADR-508/510 实证剧本执行器在非自写语境净负。
// 既有防护只有「根层 0.2 + 偏离即 None + 默认关」；缺「剧本自己的置信度」。
// 本片提供确定性信号与门控槽位；消费（wasm/advisor_eval）随批接入。
// 红线（ADR-589 §5 / L1-020）：先验只做偏置不写真值；不写 visits/Q；权重可回落；
// 建议非动作（不自动改写作者剧本）。
// ═══════════════════════════════════════════════════════════════════════════

/// 外部证据（里程碑进度 / 条件矛盾）——确定性输入；缺省零值 = 仅按观测动作计算。
///
/// 里程碑语义（goal_layer/v1 契约）：由 `core/battle-core/src/gamescript.rs` 的
/// `Completed`/`Lost` 转移与 `eval_fail` 计数；条件矛盾 = 敌方阵容假设与剧本当前步
/// `when` 条件冲突（CORR-BATTLE-096「矛盾弃置」）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScriptConfidenceEvidence {
    /// goal `Completed` 转移计数。
    pub milestones_completed: usize,
    /// goal `Lost` 转移（或 eval_fail）计数。
    pub milestones_lost: usize,
    /// 敌方阵容假设 × 剧本条件矛盾。
    pub condition_contradicted: bool,
}

/// 剧本先验置信度（0..=1）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScriptConfidence {
    /// 0..=1；0 = 完全让位（不偏置，行为逐值等价无先验），1 = 完全按计划偏置。
    pub value: f64,
    #[serde(default)]
    pub factors: ScriptConfidenceFactors,
    /// 触发/降级原因（不静默）。
    #[serde(default)]
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ScriptConfidenceFactors {
    /// 累计显著偏离动作数（未命中当前步的 skill/switch/magic 行；`is_significant_plan_action` 同口径）。
    #[serde(default)]
    pub deviation_count: usize,
    #[serde(default)]
    pub milestones_completed: usize,
    #[serde(default)]
    pub milestones_lost: usize,
    #[serde(default)]
    pub condition_contradicted: bool,
    #[serde(default)]
    pub steps_total: usize,
    #[serde(default)]
    pub steps_done: usize,
}

/// 确定性重规划建议（**建议非动作**：不改写作者剧本，goal_layer_v1 §4）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReplanAdvice {
    /// `condition_contradicted` / `milestone_lost` / `deviation_heavy`。
    pub kind: String,
    /// 当前步（1-based；无当前步 = None）。
    pub step_index: Option<usize>,
    /// 建议文本（中文短句）。
    pub detail: String,
    #[serde(default)]
    pub reasons: Vec<String>,
}

/// 计算剧本先验置信度（确定性纯函数，无随机、无 IO；无剧本/解析失败返回 None）。
///
/// ## 实际实现效果（ADR-591 D2）
/// - **偏离滞回**：按 `advance_plan_cursor` 同口径扫描观测史，累计显著未命中动作数
///   （`deviation_count`，不因步骤推进清零——残留累计，体现剧本贴合度退化）；
///   扣分 = `min(deviation_count, 4) × 0.25`（线性 cap；与 τ_eff 软门的差距见 ADR-591 追记）；
/// - **里程碑失效**：`milestones_lost == 1` 额外 −0.5；`≥ 2` 直接 0；
/// - **矛盾弃置**：`condition_contradicted = true` ⇒ 直接 0（CORR-BATTLE-096）；
/// - 值 = `clamp(1 − 扣分, 0, 1)`，四舍五入到 1e-6 保持确定性 f64；
/// - 所有触发词落 `reasons`（显式不静默）。
pub fn script_confidence(
    raw: &str,
    observed: &[ObservedPlanAction],
    evidence: &ScriptConfidenceEvidence,
) -> Option<ScriptConfidence> {
    let block = parse_team_plan(raw, None)?;
    if block.status != STATUS_OK || block.steps.is_empty() {
        return None;
    }
    let total = block.steps.len();
    let mut current = 0usize;
    let mut deviation_count = 0usize;
    for act in observed {
        if current >= total {
            break;
        }
        let step = &block.steps[current];
        if action_matches_step(step, act) {
            current += 1;
            continue;
        }
        if is_significant_plan_action(act) && step_has_plan_actions(step) {
            deviation_count += 1;
        }
    }
    let mut value = 1.0f64;
    let mut reasons: Vec<String> = Vec::new();
    if deviation_count > 0 {
        value -= (deviation_count.min(4) as f64) * 0.25;
        reasons.push(format!("deviation_penalty:{deviation_count}"));
    }
    if evidence.milestones_lost >= 2 {
        value = 0.0;
        reasons.push(format!("milestones_lost_fatal:{}", evidence.milestones_lost));
    } else if evidence.milestones_lost == 1 {
        value -= 0.5;
        reasons.push("milestones_lost:1".to_string());
    }
    if evidence.condition_contradicted {
        value = 0.0;
        reasons.push("condition_contradicted".to_string());
    }
    let value = (value.clamp(0.0, 1.0) * 1_000_000.0).round() / 1_000_000.0;
    Some(ScriptConfidence {
        value,
        factors: ScriptConfidenceFactors {
            deviation_count,
            milestones_completed: evidence.milestones_completed,
            milestones_lost: evidence.milestones_lost,
            condition_contradicted: evidence.condition_contradicted,
            steps_total: total,
            steps_done: current,
        },
        reasons,
    })
}

/// 置信度门控版槽位表：`slot → confidence`（与 `plan_prior_slots` 同口径，乘性缩放）。
///
/// 数学等价于 `plan_weight = 0.2 × confidence`（PUCT 计划项对槽位值线性）；
/// `confidence <= 0`（或非有限）⇒ **空表** ⇒ 无槽位 ⇒ 行为逐值等价无先验
/// （与 `bounded_exploit` / ADR-589 §5.5 的「slots.is_empty() ⇒ 逐值不变」契约同型）。
pub fn plan_prior_slots_with_confidence(
    state: &BattleState,
    side: usize,
    root_actions: &[BattleAction],
    hint: &PlanPriorHint,
    confidence: f64,
) -> HashMap<u16, f64> {
    if !confidence.is_finite() || confidence <= 0.0 {
        return HashMap::new();
    }
    let scaled = confidence.min(1.0);
    let mut slots = plan_prior_slots(state, side, root_actions, hint);
    for value in slots.values_mut() {
        *value *= scaled;
    }
    slots
}

/// 确定性重规划建议（建议非动作；不改写作者剧本，不写任何引擎真值）。
///
/// 触发序（首个命中即返回）：① `condition_contradicted`（敌方阵容假设与剧本条件矛盾 →
/// 按通用对策打并复核阵容）→ ② `milestones_lost`（里程碑失效 → 复核当前计划是否仍成立）
/// → ③ `deviation_heavy`（累计显著偏离 ≥2 → 剧本贴合度差，建议少依赖计划线）。
/// 无触发返回 None。
pub fn replan_advice(
    raw: &str,
    observed: &[ObservedPlanAction],
    evidence: &ScriptConfidenceEvidence,
) -> Option<ReplanAdvice> {
    let block = parse_team_plan(raw, None)?;
    if block.status != STATUS_OK || block.steps.is_empty() {
        return None;
    }
    let confidence = script_confidence(raw, observed, evidence)?;
    let current = confidence.factors.steps_done;
    let step_index = if current < block.steps.len() {
        Some(current + 1)
    } else {
        None
    };
    if evidence.condition_contradicted {
        return Some(ReplanAdvice {
            kind: "condition_contradicted".to_string(),
            step_index,
            detail: "敌方阵容假设与剧本条件矛盾：先按通用对策打并复核阵容假设，不要按原剧本条件硬走（建议非动作，不自动改写剧本）".to_string(),
            reasons: confidence.reasons.clone(),
        });
    }
    if evidence.milestones_lost > 0 {
        return Some(ReplanAdvice {
            kind: "milestone_lost".to_string(),
            step_index,
            detail: "剧本里程碑已失效：复核当前计划是否仍成立，必要时改走通用解/换线（建议非动作，不自动改写剧本）".to_string(),
            reasons: confidence.reasons.clone(),
        });
    }
    if confidence.factors.deviation_count >= 2 {
        return Some(ReplanAdvice {
            kind: "deviation_heavy".to_string(),
            step_index,
            detail: "实际打法已多次偏离剧本：计划线/先验权重已按置信度下调，建议以局面通用解为主（建议非动作）".to_string(),
            reasons: confidence.reasons.clone(),
        });
    }
    None
}

/// RM-AI-031 条件矛盾判定素材：当前计划步的 `when` 条件表达式。
///
/// 从 raw 剧本 JSON 的 `steps[current].when` 重新 `parse_team_when`（`TeamPlanStep`
/// 只保 text/status/trusted，丢了 expr）；`current` 与 `advance_plan_cursor` 同口径。
/// 无当前步 / 无 when / when 解析失败 ⇒ None（不猜）。
pub fn current_step_when(
    raw: &str,
    observed: &[ObservedPlanAction],
) -> Option<crate::gamescript_condition::ConditionWhen> {
    let block = parse_team_plan(raw, None)?;
    if block.status != STATUS_OK || block.steps.is_empty() {
        return None;
    }
    let (current, _) = advance_plan_cursor(&block, observed);
    if current >= block.steps.len() {
        return None;
    }
    let parsed: Value = serde_json::from_str(raw.trim()).ok()?;
    let when_raw = parsed.get("steps")?.get(current)?.get("when")?;
    crate::gamescript_condition::parse_team_when(when_raw).ok()
}

/// RM-AI-031 条件矛盾判定（CORR-BATTLE-096 矛盾弃置）：当前步 `when` 条件 × 敌方
/// 阵容是否矛盾。
///
/// 口径（保守，ADR-591 追记）：仅当表达式为**纯阵容静态**（`is_roster_static`：
/// 仅 `OpponentHasPet` + 布尔组合）且 `eval_when` 明确求值为 `Tri::False` 时判矛盾——
/// True / Unknown（阵容未揭示 `opponent_team_unrevealed`）/ 含动态原子的表达式一律
/// 不判（HP/回合类 False 是瞬态，不能推出「条件永不成立」）。
pub fn script_when_contradicted(
    raw: &str,
    observed: &[ObservedPlanAction],
    state: &BattleState,
    side: usize,
    legal: &[BattleAction],
) -> bool {
    let Some(when) = current_step_when(raw, observed) else {
        return false;
    };
    if !crate::gamescript_condition::is_roster_static(&when.expr) {
        return false;
    }
    matches!(
        crate::gamescript_condition::eval_when(&when, state, side, legal),
        battle_core::gamescript::Tri::False
    )
}

fn goal_label(goal: &str) -> String {
    let trimmed = goal.trim();
    if trimmed.is_empty() {
        return "未命名".to_string();
    }
    let table = crate::perception::intent::skeleton::GamescriptLibraryTable::embedded();
    if let Some(entry) = table
        .vocab()
        .iter()
        .find(|g| g.id == trimmed || g.name == trimmed)
    {
        return entry.name.clone();
    }
    trimmed.to_string()
}

fn action_matches_step(step: &TeamPlanStep, act: &ObservedPlanAction) -> bool {
    let routes_actions = step.routes.iter().flat_map(|r| r.actions.iter());
    for plan_action in step.actions.iter().chain(routes_actions) {
        match plan_action.kind.as_str() {
            "skill" => {
                if let Some(rid) = plan_action.ref_id.as_deref() {
                    if let Ok(id) = rid.parse::<u64>() {
                        if act.skill_id == Some(id) {
                            return true;
                        }
                    }
                    if !rid.is_empty() && act.text.contains(rid) {
                        return true;
                    }
                }
            }
            "item" => {
                if let Some(rid) = plan_action.ref_id.as_deref() {
                    if !rid.is_empty() && act.text.contains(rid) {
                        return true;
                    }
                }
            }
            "switch_in" => {
                if act.kind == "switch" {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

fn step_has_plan_actions(step: &TeamPlanStep) -> bool {
    !step.actions.is_empty() || step.routes.iter().any(|r| !r.actions.is_empty())
}

fn is_significant_plan_action(act: &ObservedPlanAction) -> bool {
    matches!(act.kind.as_str(), "skill" | "switch" | "magic")
}

/// 计划步期望的一行短文本（优先 description，其次可读动作标签，再退 goal 名）。
fn step_expected_label(step: &TeamPlanStep) -> String {
    if !step.description.is_empty() {
        return sanitize_text(&step.description, 28);
    }
    for action in step
        .actions
        .iter()
        .chain(step.routes.iter().flat_map(|r| r.actions.iter()))
    {
        match action.kind.as_str() {
            "item" => {
                if let Some(rid) = action.ref_id.as_deref() {
                    if !rid.is_empty() {
                        return format!("道具「{}」", sanitize_text(rid, 20));
                    }
                }
            }
            "switch_in" => return "换上成员".to_string(),
            "skill" => {
                if !action.label.contains("id:") && !action.label.is_empty() {
                    return sanitize_text(&action.label, 28);
                }
            }
            _ => {}
        }
    }
    sanitize_text(&goal_label(&step.goal), 28)
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn state_with_skill(id: &str, name: &str) -> BattleState {
        let pet = PetBattleState {
            spec: BattlePetSpec {
                name: "雪影冰灵".to_string(),
                skills: vec![BattleSkillSpec {
                    id: id.to_string(),
                    name: name.to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            ..Default::default()
        };
        BattleState {
            sides: vec![BattleSide {
                pets: vec![pet],
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn parse_valid_plan_resolves_skill_and_condition_trust() {
        let raw = serde_json::json!({
            "schema": "team_gamescript/v1",
            "vocab_version": "2026-12-12.1",
            "steps": [
                {
                    "goal": "setup_weather",
                    "description": "先上雪影冰灵开天气",
                    "actions": [{ "type": "skill", "ref": 7160430 }],
                },
                {
                    "goal": "sweep",
                    "description": "压血线后收割",
                    "when": {
                        "text": "对面血量低于30%时",
                        "status": "explicit",
                        "expr": { "kind": "opponent_hp_pct_below", "value": 30 }
                    },
                    "actions": [
                        { "type": "skill", "ref": 7000010 },
                        { "type": "skill", "ref": 9999999, "join": "or" }
                    ],
                    "routes": [
                        {
                            "description": "对面压能就换",
                            "join": "or",
                            "when": {
                                "text": "预计对手会出状态技能",
                                "status": "inferred",
                                "expr": { "kind": "opponent_expected_status" }
                            },
                            "actions": [{ "type": "switch_in" }]
                        }
                    ]
                }
            ]
        })
        .to_string();
        let state = state_with_skill("7160430", "吹雪");
        let plan = parse_team_plan(&raw, Some(&state)).expect("valid plan block");
        assert_eq!(plan.status, STATUS_OK);
        assert_eq!(plan.steps_total, 2);
        assert_eq!(plan.steps.len(), 2);
        assert!(plan.steps[0].condition.is_none());
        assert_eq!(plan.steps[0].actions[0].label, "技能「吹雪」");
        let cond = plan.steps[1].condition.as_ref().unwrap();
        assert!(cond.trusted, "explicit + concrete expr 应为可信");
        assert_eq!(plan.steps[1].actions[0].label, "技能「聚能」");
        assert_eq!(plan.steps[1].actions[0].join, "seq");
        assert_eq!(plan.steps[1].actions[1].join, "or");
        assert!(plan.steps[1].actions[1].label.contains("9999999"));
        let unknown_cond = plan.steps[1].routes[0].condition.as_ref().unwrap();
        assert!(!unknown_cond.trusted, "inferred 不可当事实");
        let text = render_plan_section(&plan);
        assert!(text.contains("【我方剧本计划（用户手写队卡）】"));
        assert!(text.contains("技能「吹雪」"), "{text}");
        assert!(text.contains("待确认·不可当事实"), "{text}");
        assert!(text.contains("或"), "{text}");
    }

    #[test]
    fn invalid_inputs_degrade_explicitly_without_panic() {
        assert!(parse_team_plan("   ", None).is_none());
        let bad = parse_team_plan("{bad", None).unwrap();
        assert_eq!(bad.status, STATUS_INVALID_JSON);
        assert!(render_plan_section(&bad).contains("未载入"));

        let wrong = parse_team_plan(r#"{"schema":"team_gamescript/v0","steps":[]}"#, None).unwrap();
        assert_eq!(wrong.status, STATUS_UNSUPPORTED_SCHEMA);
        assert!(render_plan_section(&wrong).contains("未载入"));

        let empty = parse_team_plan(r#"{"schema":"team_gamescript/v1"}"#, None).unwrap();
        assert_eq!(empty.status, STATUS_OK);
        assert!(render_plan_section(&empty).contains("步骤为空"));
        assert!(empty.warnings.iter().any(|w| w.contains("steps_missing")));
    }

    #[test]
    fn unresolved_expr_is_never_trusted() {
        let raw = serde_json::json!({
            "schema": "team_gamescript/v1",
            "steps": [{
                "goal": "sweep",
                "when": {
                    "text": "如果情况合适",
                    "status": "confirmed",
                    "expr": { "kind": "unresolved" }
                }
            }]
        })
        .to_string();
        let plan = parse_team_plan(&raw, None).unwrap();
        let cond = plan.steps[0].condition.as_ref().unwrap();
        assert!(!cond.trusted, "expr unresolved 即使 status=confirmed 也不可信");
    }

    #[test]
    fn plan_line_view_advances_and_flags_deviation() {
        let raw = serde_json::json!({
            "schema": "team_gamescript/v1",
            "steps": [
                {
                    "goal": "setup_weather",
                    "description": "雪影冰灵使用冬至铺暴风雪",
                    "actions": [{ "type": "skill", "ref": 7160430 }]
                },
                {
                    "goal": "sweep",
                    "description": "冰雹收割",
                    "actions": [{ "type": "skill", "ref": 7000010 }]
                }
            ]
        })
        .to_string();

        // 初始：第1步当前
        let v0 = plan_line_view(&raw, &[]).unwrap();
        assert_eq!(v0.status, STATUS_OK);
        assert_eq!(v0.total, 2);
        assert_eq!(v0.current_index, Some(1));
        assert_eq!(v0.steps[0].state, "current");
        assert_eq!(v0.steps[1].state, "todo");
        assert!(v0.deviation.is_none());

        // 命中第1步技能 ⇒ 推进到第2步
        let v1 = plan_line_view(
            &raw,
            &[ObservedPlanAction {
                kind: "skill".to_string(),
                text: "我方雪影冰灵使用了【冬至】".to_string(),
                skill_id: Some(7160430),
                switch_to_name: None,
            }],
        )
        .unwrap();
        assert_eq!(v1.current_index, Some(2));
        assert_eq!(v1.steps[0].state, "done");
        assert_eq!(v1.steps[1].state, "current");
        assert!(v1.deviation.is_none());

        // 非计划动作（显著动作）⇒ 偏离，不推进
        let v2 = plan_line_view(
            &raw,
            &[
                ObservedPlanAction {
                    kind: "skill".to_string(),
                    text: "我方雪影冰灵使用了【冬至】".to_string(),
                    skill_id: Some(7160430),
                    switch_to_name: None,
                },
                ObservedPlanAction {
                    kind: "skill".to_string(),
                    text: "我方雪影冰灵使用了【吹雪】".to_string(),
                    skill_id: Some(999_999),
                    switch_to_name: None,
                },
            ],
        )
        .unwrap();
        assert_eq!(v2.current_index, Some(2));
        assert_eq!(v2.steps[1].state, "deviated");
        let dev = v2.deviation.as_ref().expect("偏离应被记录");
        assert_eq!(dev.step_index, 2);
        assert!(dev.actual.contains("吹雪"));
        assert!(dev.expected.contains("冰雹收割"));

        // 计划内动作到达 ⇒ 完成并清除偏离
        let v3 = plan_line_view(
            &raw,
            &[
                ObservedPlanAction {
                    kind: "skill".to_string(),
                    text: "使用冬至".to_string(),
                    skill_id: Some(7160430),
                    switch_to_name: None,
                },
                ObservedPlanAction {
                    kind: "skill".to_string(),
                    text: "使用吹雪".to_string(),
                    skill_id: Some(999_999),
                    switch_to_name: None,
                },
                ObservedPlanAction {
                    kind: "magic".to_string(),
                    text: "使用聚能".to_string(),
                    skill_id: Some(7000010),
                    switch_to_name: None,
                },
            ],
        )
        .unwrap();
        assert!(v3.completed);
        assert_eq!(v3.current_index, None);
        assert!(v3.deviation.is_none());
        assert!(v3.steps.iter().all(|s| s.state == "done"));
    }

    #[test]
    fn plan_line_view_degrades_explicitly() {
        assert!(plan_line_view("   ", &[]).is_none());
        let bad = plan_line_view("{bad", &[]).unwrap();
        assert_eq!(bad.status, STATUS_INVALID_JSON);
        let wrong = plan_line_view(r#"{"schema":"x","steps":[]}"#, &[]).unwrap();
        assert_eq!(wrong.status, STATUS_UNSUPPORTED_SCHEMA);
        let empty = plan_line_view(r#"{"schema":"team_gamescript/v1","steps":[]}"#, &[]).unwrap();
        assert_eq!(empty.status, STATUS_OK);
        assert_eq!(empty.total, 0);
        assert!(empty.steps.is_empty());
    }

    fn state_with_two_skills() -> BattleState {
        let mk = |name: &str, id: &str| PetBattleState {
            spec: BattlePetSpec {
                name: name.to_string(),
                skills: vec![
                    BattleSkillSpec {
                        id: "7160430".to_string(),
                        name: "冬至".to_string(),
                        ..Default::default()
                    },
                    BattleSkillSpec {
                        id: id.to_string(),
                        name: "聚能".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            ..Default::default()
        };
        BattleState {
            sides: vec![BattleSide {
                pets: vec![mk("雪影冰灵", "7000010"), mk("饮雪狂兽", "7000030")],
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn plan_prior_hint_follows_current_step_and_suppresses_on_deviation() {
        let raw = serde_json::json!({
            "schema": "team_gamescript/v1",
            "steps": [
                { "goal": "setup_weather", "actions": [{ "type": "skill", "ref": 7160430 }] },
                { "goal": "sweep", "actions": [{ "type": "skill", "ref": 7000010 }] }
            ]
        })
        .to_string();
        let h0 = plan_prior_hint(&raw, &[]).expect("第 1 步应有提示");
        assert_eq!(h0.step_index, 1);
        assert_eq!(h0.actions.len(), 1);
        assert_eq!(h0.actions[0].kind, "skill");
        assert_eq!(h0.actions[0].ref_id.as_deref(), Some("7160430"));
        assert!(h0.warnings.is_empty(), "warnings={:?}", h0.warnings);

        // 第 1 步命中 ⇒ 推进到第 2 步（聚能）
        let h1 = plan_prior_hint(
            &raw,
            &[ObservedPlanAction {
                kind: "skill".to_string(),
                text: "使用冬至".to_string(),
                skill_id: Some(7160430),
                switch_to_name: None,
            }],
        )
        .expect("第 2 步应有提示");
        assert_eq!(h1.step_index, 2);
        assert_eq!(h1.actions[0].ref_id.as_deref(), Some("7000010"));

        // 当前步偏离 ⇒ 不偏置（不跟用户实际动作对着干）
        assert!(
            plan_prior_hint(
                &raw,
                &[
                    ObservedPlanAction {
                        kind: "skill".to_string(),
                        text: "使用冬至".to_string(),
                        skill_id: Some(7160430),
                        switch_to_name: None,
                    },
                    ObservedPlanAction {
                        kind: "skill".to_string(),
                        text: "使用吹雪".to_string(),
                        skill_id: Some(999_999),
                        switch_to_name: None,
                    },
                ],
            )
            .is_none(),
            "偏离步不得给出偏置"
        );

        // 全部完成 ⇒ None
        let all = [
            ObservedPlanAction {
                kind: "skill".to_string(),
                text: "使用冬至".to_string(),
                skill_id: Some(7160430),
                switch_to_name: None,
            },
            ObservedPlanAction {
                kind: "skill".to_string(),
                text: "使用聚能".to_string(),
                skill_id: Some(7000010),
                switch_to_name: None,
            },
        ];
        assert!(plan_prior_hint(&raw, &all).is_none());
    }

    #[test]
    fn plan_prior_hint_skips_untrusted_conditions_and_unmapped_items() {
        let raw = serde_json::json!({
            "schema": "team_gamescript/v1",
            "steps": [{
                "goal": "sweep",
                "when": { "text": "条件不确定", "status": "inferred" },
                "actions": [
                    { "type": "skill", "ref": 7160430 },
                    { "type": "item", "ref": "进化之力" }
                ]
            }]
        })
        .to_string();
        let hint = plan_prior_hint(&raw, &[]).unwrap();
        assert!(hint.actions.is_empty(), "步骤条件不可信 ⇒ 不偏置");
        assert!(hint.warnings.iter().any(|w| w == "step_condition_untrusted"));

        // 步骤条件可信但单动作条件不可信 ⇒ 单动作跳过；item 不进入偏置。
        let raw2 = serde_json::json!({
            "schema": "team_gamescript/v1",
            "steps": [{
                "goal": "sweep",
                "actions": [
                    { "type": "skill", "ref": 7160430, "when": { "text": "x", "status": "inferred" } },
                    { "type": "item", "ref": "进化之力" }
                ]
            }]
        })
        .to_string();
        let hint2 = plan_prior_hint(&raw2, &[]).unwrap();
        assert!(hint2.actions.is_empty());
        assert!(hint2
            .warnings
            .iter()
            .any(|w| w.starts_with("action_condition_untrusted:")));
    }

    #[test]
    fn plan_prior_slots_maps_skill_and_switch_only_to_matching_legal_actions() {
        let state = state_with_two_skills();
        let legal = vec![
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
            BattleAction::SwitchPet {
                pet_index: 1,
                use_resonance: false,
            },
        ];
        let skill_hint = PlanPriorHint {
            step_index: 1,
            goal: "setup_weather".into(),
            actions: vec![PlanPriorAction {
                kind: "skill".into(),
                ref_id: Some("7160430".into()),
                label: "技能「冬至」".into(),
            }],
            warnings: vec![],
            confidence: 1.0,
        };
        let slots = plan_prior_slots(&state, 0, &legal, &skill_hint);
        assert_eq!(slots.get(&0), Some(&1.0), "技能 0 应命中槽位 0");
        assert!(!slots.contains_key(&6), "技能 1 不偏置");
        assert!(!slots.contains_key(&48), "换人不偏置");

        // 聚能按名称匹配（id 与 7000010 不同也命中）
        let energy_hint = PlanPriorHint {
            step_index: 1,
            goal: "energy".into(),
            actions: vec![PlanPriorAction {
                kind: "skill".into(),
                ref_id: Some("7000010".into()),
                label: "技能「聚能」".into(),
            }],
            warnings: vec![],
            confidence: 1.0,
        };
        let slots2 = plan_prior_slots(&state, 0, &legal, &energy_hint);
        assert_eq!(slots2.get(&6), Some(&1.0), "技能 1=聚能应命中槽 1×6");

        let switch_hint = PlanPriorHint {
            step_index: 1,
            goal: "pivot".into(),
            actions: vec![PlanPriorAction {
                kind: "switch_in".into(),
                ref_id: None,
                label: "换上".into(),
            }],
            warnings: vec![],
            confidence: 1.0,
        };
        let slots3 = plan_prior_slots(&state, 0, &legal, &switch_hint);
        assert_eq!(slots3.get(&50), Some(&1.0), "换人 pet_index=1 ⇒ 48+1*2=50");
    }

    // ── RM-AI-031 剩余批 B：条件矛盾判定（is_roster_static × eval_when False）──

    /// 含敌方两宠的 state（剧本 `when` 求值用）。
    fn state_with_opponent_pets() -> BattleState {
        let mk = |name: &str| PetBattleState {
            spec: BattlePetSpec {
                name: name.to_string(),
                ..Default::default()
            },
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![mk("雪影冰灵")],
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![mk("陨星虫"), mk("花衣蝶")],
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    fn when_script(when: serde_json::Value) -> String {
        serde_json::json!({
            "schema": "team_gamescript/v1",
            "steps": [{
                "goal": "setup_weather",
                "when": when,
                "actions": [{ "type": "skill", "ref": 7160430 }]
            }]
        })
        .to_string()
    }

    #[test]
    fn is_roster_static_accepts_only_has_pet_combos() {
        use crate::gamescript_condition::{is_roster_static, ConditionExpr};
        assert!(is_roster_static(&ConditionExpr::OpponentHasPet {
            name: "花衣蝶".into()
        }));
        assert!(is_roster_static(&ConditionExpr::AllOf {
            items: vec![
                ConditionExpr::OpponentHasPet { name: "a".into() },
                ConditionExpr::Not {
                    item: Box::new(ConditionExpr::OpponentHasPet { name: "b".into() }),
                },
            ],
        }));
        // 混合动态原子 ⇒ false（保守：瞬态 False 不能判矛盾）
        assert!(!is_roster_static(&ConditionExpr::AllOf {
            items: vec![
                ConditionExpr::OpponentHasPet { name: "a".into() },
                ConditionExpr::TurnAtMost { value: 5 },
            ],
        }));
        assert!(!is_roster_static(&ConditionExpr::OpponentActivePet {
            name: "a".into()
        }));
        assert!(!is_roster_static(&ConditionExpr::SelfHpPctBelow { value: 0.5 }));
        assert!(!is_roster_static(&ConditionExpr::Unresolved));
        assert!(!is_roster_static(&ConditionExpr::AllOf { items: vec![] }));
    }

    #[test]
    fn script_when_contradicted_only_on_static_false() {
        let state = state_with_opponent_pets();
        let legal = vec![];

        // 对手阵容有花衣蝶：条件满足 ⇒ 不矛盾。
        let ok = when_script(serde_json::json!({
            "text": "对手有花衣蝶", "status": "explicit",
            "expr": {"kind": "opponent_has_pet", "name": "花衣蝶"}
        }));
        assert!(!script_when_contradicted(&ok, &[], &state, 0, &legal));

        // 对手阵容没有的宠：纯阵容静态条件求值 False ⇒ 矛盾。
        let bad = when_script(serde_json::json!({
            "text": "对手有火焰龙", "status": "explicit",
            "expr": {"kind": "opponent_has_pet", "name": "不存在的宠"}
        }));
        assert!(script_when_contradicted(&bad, &[], &state, 0, &legal));
        // 矛盾 ⇒ 置信度 0（script_confidence 既有语义）。
        let ev = ScriptConfidenceEvidence {
            condition_contradicted: true,
            ..Default::default()
        };
        let raw_no_when = serde_json::json!({
            "schema": "team_gamescript/v1",
            "steps": [{ "goal": "setup_weather", "actions": [{ "type": "skill", "ref": 7160430 }] }]
        })
        .to_string();
        assert_eq!(
            script_confidence(&raw_no_when, &[], &ev).unwrap().value,
            0.0
        );

        // 动态条件求值 False（回合已过）⇒ 不判矛盾（保守）。
        let dynraw = when_script(serde_json::json!({
            "text": "前5回合", "status": "explicit",
            "expr": {"kind": "turn_at_most", "value": 5}
        }));
        let mut late = state.clone();
        late.turn = 9;
        assert!(!script_when_contradicted(&dynraw, &[], &late, 0, &legal));

        // 未揭示（占位槽）：eval_when Unknown ⇒ 不判矛盾。
        let mut unrevealed = state.clone();
        unrevealed.sides[1].pets.push({
            let mut p = PetBattleState {
                spec: BattlePetSpec { name: "占位".to_string(), ..Default::default() },
                ..Default::default()
            };
            p.is_placeholder = true;
            p
        });
        let bad2 = when_script(serde_json::json!({
            "text": "对手有火焰龙", "status": "explicit",
            "expr": {"kind": "opponent_has_pet", "name": "不存在的宠"}
        }));
        assert!(!script_when_contradicted(&bad2, &[], &unrevealed, 0, &legal));

        // 无 when 字段 / 无剧本 ⇒ 不判。
        assert!(!script_when_contradicted(&raw_no_when, &[], &state, 0, &legal));
        assert!(!script_when_contradicted("", &[], &state, 0, &legal));
    }
}
