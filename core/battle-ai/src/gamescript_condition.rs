//! 剧本卡 v1.5 结构化条件（`when`）解析 / 校验 / 三值求值。
//!
//! ## 当前实际实现效果
//! - 契约镜像 TS `GamescriptWhen`：`{text, status, expr}`，状态四档
//!   `explicit / inferred / confirmed / unresolved`；
//! - **可信门**：只有 `explicit` / `confirmed` 且不含 `unresolved` 才允许求值；
//!   `inferred` / `unresolved` 一律 `Tri::Unknown("condition_untrusted:*")`，执行器显式跳过，
//!   **绝不当作无条件执行**（L1-019）；
//! - 支持谓词：逻辑 all_of / any_of / not、血量百分比 / 能量阈值、异常状态层数、
//!   `self_defense_skill_ready`（合法动作里存在防御技 UseSkill = 可使用防御技，用户「有盾点盾」口径）；
//!   v1.7（ADR-524）：`turn_at_most` / `turn_at_least`（`BattleState.turn`，从 1 起）、
//!   `self_devotion_at_least` / `opponent_devotion_at_least`（`BattleSide.devotions`，devotion 五类或
//!   `any`=全部类型合计层数）、`opponent_active_pet` / `opponent_has_pet`（按精灵名匹配；未揭示
//!   占位槽 → `Tri::Unknown` 显式跳过，不猜）；
//! - `opponent_expected_attack` / `opponent_expected_status` 是策略预测（非当前局面可观测）：
//!   即使 confirmed 也返回 `Tri::Unknown("predictive_condition_unobservable")`，不猜；
//! - 读门校验严格：未知 kind/字段、越界值、非法状态名、状态与 expr 不一致、
//!   explicit 含预测谓词、嵌套 >4 / 节点 >16 → 错误（调用方降级 unresolved + warning）。

use battle_core::gamescript::Tri;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::models::status_effect::StatusType;
use battle_core::models::DevotionType;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_TEXT_CHARS: usize = 200;
const MAX_DEPTH: usize = 4;
const MAX_NODES: usize = 16;
/// v1.7（ADR-524）：when.options 上限（与 TS 契约一致）。
const MAX_CONDITION_OPTIONS: usize = 4;
const MAX_OPTION_LABEL_CHARS: usize = 80;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConditionStatus {
    Explicit,
    Inferred,
    Confirmed,
    Unresolved,
}

impl ConditionStatus {
    pub fn is_trusted(self) -> bool {
        matches!(self, ConditionStatus::Explicit | ConditionStatus::Confirmed)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ConditionStatus::Explicit => "explicit",
            ConditionStatus::Inferred => "inferred",
            ConditionStatus::Confirmed => "confirmed",
            ConditionStatus::Unresolved => "unresolved",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConditionExpr {
    AllOf { items: Vec<ConditionExpr> },
    AnyOf { items: Vec<ConditionExpr> },
    Not { item: Box<ConditionExpr> },
    SelfHpPctBelow { value: f64 },
    SelfHpPctAtLeast { value: f64 },
    OpponentHpPctBelow { value: f64 },
    OpponentHpPctAtLeast { value: f64 },
    SelfEnergyBelow { value: i32 },
    SelfEnergyAtLeast { value: i32 },
    OpponentEnergyBelow { value: i32 },
    OpponentEnergyAtLeast { value: i32 },
    SelfHasStatus {
        status: String,
        #[serde(default)]
        min_stacks: Option<i32>,
    },
    OpponentHasStatus {
        status: String,
        #[serde(default)]
        min_stacks: Option<i32>,
    },
    SelfDefenseSkillReady,
    OpponentExpectedAttack,
    OpponentExpectedStatus,
    /// v1.7：回合（从 1 起）。
    TurnAtMost { value: i32 },
    TurnAtLeast { value: i32 },
    /// v1.7：奉献层数（devotion = 五类之一或 `any`=全部类型合计）。
    SelfDevotionAtLeast { devotion: String, value: i32 },
    OpponentDevotionAtLeast { devotion: String, value: i32 },
    /// v1.7：对手精灵（按精灵名匹配；对手首发/场上 / 对手队伍中）。
    OpponentActivePet { name: String },
    OpponentHasPet { name: String },
    Unresolved,
}

/// v1.7（ADR-524）：条件候选解读选项（`expr=None` 表示「不是条件，只是打法说明」）。
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConditionWhenOption {
    pub label: String,
    #[serde(default)]
    pub expr: Option<ConditionExpr>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConditionWhen {
    pub text: String,
    pub status: ConditionStatus,
    pub expr: ConditionExpr,
    /// v1.7（ADR-524）：候选解读选项（可选；读门校验后**引擎忽略**，只供作者面澄清对话用）。
    #[serde(default)]
    pub options: Option<Vec<ConditionWhenOption>>,
}

impl ConditionWhen {
    /// 读门降级兜底：结构/语义非法时统一落 unresolved（保留原文提示，不丢条件、不静默）。
    pub fn invalid_from_raw(raw: &Value) -> Self {
        let text = raw
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("条件待确认")
            .chars()
            .take(MAX_TEXT_CHARS)
            .collect::<String>();
        Self {
            text: if text.trim().is_empty() {
                "条件待确认".to_string()
            } else {
                text
            },
            status: ConditionStatus::Unresolved,
            expr: ConditionExpr::Unresolved,
            options: None,
        }
    }
}

fn reject_unknown_keys(obj: &serde_json::Map<String, Value>, allowed: &[&str], label: &str) -> Result<(), String> {
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("{label}：不支持的字段 {key}"));
        }
    }
    Ok(())
}

fn validate_raw_expr(raw: &Value, depth: usize, nodes: &mut usize) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err(format!("条件嵌套超过 {MAX_DEPTH} 层"));
    }
    let Some(obj) = raw.as_object() else {
        return Err("条件表达式必须为对象".to_string());
    };
    *nodes += 1;
    if *nodes > MAX_NODES {
        return Err(format!("条件节点数超过 {MAX_NODES}"));
    }
    let Some(kind) = obj.get("kind").and_then(Value::as_str) else {
        return Err("条件表达式 kind 必须为字符串".to_string());
    };
    match kind {
        "all_of" | "any_of" => {
            reject_unknown_keys(obj, &["kind", "items"], kind)?;
            let Some(items) = obj.get("items").and_then(Value::as_array) else {
                return Err(format!("{kind}.items 必须为 1..4 项数组"));
            };
            if items.is_empty() || items.len() > 4 {
                return Err(format!("{kind}.items 必须为 1..4 项数组"));
            }
            for item in items {
                validate_raw_expr(item, depth + 1, nodes)?;
            }
        }
        "not" => {
            reject_unknown_keys(obj, &["kind", "item"], kind)?;
            let Some(item) = obj.get("item") else {
                return Err("not.item 缺失".to_string());
            };
            validate_raw_expr(item, depth + 1, nodes)?;
        }
        "self_hp_pct_below" | "self_hp_pct_at_least" | "opponent_hp_pct_below" | "opponent_hp_pct_at_least" => {
            reject_unknown_keys(obj, &["kind", "value"], kind)?;
            let Some(v) = obj.get("value").and_then(Value::as_f64) else {
                return Err(format!("{kind}.value 必须为 0..100 的数值"));
            };
            if !v.is_finite() || !(0.0..=100.0).contains(&v) {
                return Err(format!("{kind}.value 必须为 0..100 的数值"));
            }
        }
        "self_energy_below" | "self_energy_at_least" | "opponent_energy_below" | "opponent_energy_at_least" => {
            reject_unknown_keys(obj, &["kind", "value"], kind)?;
            let Some(v) = obj.get("value").and_then(Value::as_i64) else {
                return Err(format!("{kind}.value 必须为 0..99 的整数"));
            };
            if !(0..=99).contains(&v) {
                return Err(format!("{kind}.value 必须为 0..99 的整数"));
            }
        }
        "self_has_status" | "opponent_has_status" => {
            reject_unknown_keys(obj, &["kind", "status", "min_stacks"], kind)?;
            let valid_status = obj
                .get("status")
                .and_then(Value::as_str)
                .map(|s| StatusType::parse(s).is_some())
                .unwrap_or(false);
            if !valid_status {
                return Err(format!("{kind}.status 必须为 poison/burn/freeze/parasite/stun/paralysis"));
            }
            if let Some(min) = obj.get("min_stacks") {
                let ok = min
                    .as_i64()
                    .map(|n| (1..=99).contains(&n))
                    .unwrap_or(false);
                if !ok {
                    return Err(format!("{kind}.min_stacks 必须为 1..99 的整数"));
                }
            }
        }
        "self_defense_skill_ready" | "opponent_expected_attack" | "opponent_expected_status" | "unresolved" => {
            reject_unknown_keys(obj, &["kind"], kind)?;
        }
        "turn_at_most" | "turn_at_least" => {
            reject_unknown_keys(obj, &["kind", "value"], kind)?;
            let ok = obj
                .get("value")
                .and_then(Value::as_i64)
                .map(|n| (1..=99).contains(&n))
                .unwrap_or(false);
            if !ok {
                return Err(format!("{kind}.value 必须为 1..99 的整数"));
            }
        }
        "self_devotion_at_least" | "opponent_devotion_at_least" => {
            reject_unknown_keys(obj, &["kind", "devotion", "value"], kind)?;
            let valid_devotion = obj
                .get("devotion")
                .and_then(Value::as_str)
                .map(|s| matches!(s, "doze" | "power" | "cocoon" | "bind" | "combo" | "any"))
                .unwrap_or(false);
            if !valid_devotion {
                return Err(format!("{kind}.devotion 必须为 doze/power/cocoon/bind/combo/any"));
            }
            let ok = obj
                .get("value")
                .and_then(Value::as_i64)
                .map(|n| (1..=99).contains(&n))
                .unwrap_or(false);
            if !ok {
                return Err(format!("{kind}.value 必须为 1..99 的整数"));
            }
        }
        "opponent_active_pet" | "opponent_has_pet" => {
            reject_unknown_keys(obj, &["kind", "name"], kind)?;
            let ok = obj
                .get("name")
                .and_then(Value::as_str)
                .map(|s| {
                    let t = s.trim();
                    !t.is_empty() && t.chars().count() <= 40
                })
                .unwrap_or(false);
            if !ok {
                return Err(format!("{kind}.name 必须为 1..40 字精灵名"));
            }
        }
        other => return Err(format!("未知条件 kind「{other}」")),
    }
    Ok(())
}

fn contains_unresolved(expr: &ConditionExpr) -> bool {
    match expr {
        ConditionExpr::AllOf { items } | ConditionExpr::AnyOf { items } => {
            items.iter().any(contains_unresolved)
        }
        ConditionExpr::Not { item } => contains_unresolved(item),
        ConditionExpr::Unresolved => true,
        _ => false,
    }
}

fn contains_predictive(expr: &ConditionExpr) -> bool {
    match expr {
        ConditionExpr::AllOf { items } | ConditionExpr::AnyOf { items } => {
            items.iter().any(contains_predictive)
        }
        ConditionExpr::Not { item } => contains_predictive(item),
        ConditionExpr::OpponentExpectedAttack | ConditionExpr::OpponentExpectedStatus => true,
        _ => false,
    }
}

/// 表达式是否「纯阵容静态」：仅由 `OpponentHasPet` 与 all_of/any_of/not 布尔组合构成
/// （RM-AI-031 条件矛盾判定口径，ADR-591 追记）。
///
/// 为什么限纯静态：其他原子（HP/能量/状态/回合/奉献/`OpponentActivePet`/预测类）的
/// False 都是**瞬态**（下回合可能变 True），不能据此判「条件永不成立」；只有
/// 「对手队伍里有没有某宠」是阵容静态事实——队伍全揭示后为 False 即永不可能满足，
/// 才构成「敌方阵容假设 × 剧本条件矛盾」（CORR-BATTLE-096 矛盾弃置）。
/// 混合动态表达式保守不判（批后如需扩展再立口径）。
pub fn is_roster_static(expr: &ConditionExpr) -> bool {
    match expr {
        ConditionExpr::AllOf { items } | ConditionExpr::AnyOf { items } => {
            !items.is_empty() && items.iter().all(is_roster_static)
        }
        ConditionExpr::Not { item } => is_roster_static(item),
        ConditionExpr::OpponentHasPet { .. } => true,
        _ => false,
    }
}

/// v1.7（ADR-524）：`when.options` 原始 JSON 严格校验（键/长度/内嵌表达式白名单）。
fn validate_raw_options(raw: &Value) -> Result<(), String> {
    let Some(arr) = raw.as_array() else {
        return Err("when.options 必须为 1..4 项数组".to_string());
    };
    if arr.is_empty() || arr.len() > MAX_CONDITION_OPTIONS {
        return Err(format!("when.options 必须为 1..{MAX_CONDITION_OPTIONS} 项数组"));
    }
    for (i, item) in arr.iter().enumerate() {
        let Some(o) = item.as_object() else {
            return Err(format!("when.options[{i}] 必须为对象"));
        };
        reject_unknown_keys(o, &["label", "expr"], &format!("when.options[{i}]"))?;
        let valid_label = o
            .get("label")
            .and_then(Value::as_str)
            .map(|s| {
                let t = s.trim();
                !t.is_empty() && s.chars().count() <= MAX_OPTION_LABEL_CHARS
            })
            .unwrap_or(false);
        if !valid_label {
            return Err(format!(
                "when.options[{i}].label 必须为 1..{MAX_OPTION_LABEL_CHARS} 字文字"
            ));
        }
        match o.get("expr") {
            None => return Err(format!("when.options[{i}].expr 缺失（可为 null）")),
            Some(Value::Null) => {}
            Some(expr_raw) => {
                let mut nodes = 0usize;
                validate_raw_expr(expr_raw, 1, &mut nodes)?;
            }
        }
    }
    Ok(())
}

/// v1.7（ADR-524）：`when.options` 语义校验（解析后；选项 expr 不得为 unresolved）。
fn validate_when_options(options: &[ConditionWhenOption]) -> Result<(), String> {
    if options.is_empty() || options.len() > MAX_CONDITION_OPTIONS {
        return Err(format!("when.options 必须为 1..{MAX_CONDITION_OPTIONS} 项数组"));
    }
    for (i, opt) in options.iter().enumerate() {
        if opt.label.trim().is_empty() || opt.label.chars().count() > MAX_OPTION_LABEL_CHARS {
            return Err(format!(
                "when.options[{i}].label 必须为 1..{MAX_OPTION_LABEL_CHARS} 字文字"
            ));
        }
        if let Some(expr) = &opt.expr {
            if contains_unresolved(expr) {
                return Err(format!("when.options[{i}].expr 不得为 unresolved"));
            }
        }
    }
    Ok(())
}

/// 读门解析 + 严格校验（未知字段/越界/不一致一律 Err）。
pub fn parse_team_when(raw: &Value) -> Result<ConditionWhen, String> {
    let Some(obj) = raw.as_object() else {
        return Err("when 必须为对象".to_string());
    };
    reject_unknown_keys(obj, &["text", "status", "expr", "options"], "when")?;
    let Some(expr_raw) = obj.get("expr") else {
        return Err("when.expr 缺失".to_string());
    };
    let mut nodes = 0usize;
    validate_raw_expr(expr_raw, 1, &mut nodes)?;
    if let Some(options_raw) = obj.get("options") {
        validate_raw_options(options_raw)?;
    }
    let when: ConditionWhen = serde_json::from_value(raw.clone())
        .map_err(|e| format!("when 解析失败: {e}"))?;
    let text = when.text.trim();
    if text.is_empty() || when.text.chars().count() > MAX_TEXT_CHARS {
        return Err(format!("when.text 必须为 1..{MAX_TEXT_CHARS} 字文字"));
    }
    let has_unresolved = contains_unresolved(&when.expr);
    let has_predictive = contains_predictive(&when.expr);
    if when.status == ConditionStatus::Unresolved
        && !matches!(when.expr, ConditionExpr::Unresolved)
    {
        return Err("when.status=unresolved 时 expr 必须为 unresolved".to_string());
    }
    if when.status != ConditionStatus::Unresolved && has_unresolved {
        return Err("expr 含 unresolved 时 when.status 必须为 unresolved".to_string());
    }
    if when.status == ConditionStatus::Explicit && has_predictive {
        return Err("预计类条件（opponent_expected_*）必须标记为 inferred 或 confirmed".to_string());
    }
    if let Some(options) = &when.options {
        validate_when_options(options)?;
    }
    Ok(when)
}

fn bool_tri(v: bool) -> Tri {
    if v {
        Tri::True
    } else {
        Tri::False
    }
}

fn current_pet(state: &BattleState, side_idx: usize) -> Option<&PetBattleState> {
    state.sides.get(side_idx).map(|s| s.current_pet())
}

fn opponent_pet(state: &BattleState, side_idx: usize) -> Option<&PetBattleState> {
    let opp = match side_idx {
        0 => 1,
        1 => 0,
        _ => return None,
    };
    current_pet(state, opp)
}

fn hp_pct_state(pet: Option<&PetBattleState>, below: bool, threshold: f64) -> Tri {
    match pet {
        None => Tri::Unknown("no_side".to_string()),
        Some(p) if p.max_hp <= 0 => Tri::Unknown("hp_denominator_zero".to_string()),
        Some(p) => {
            let pct = p.current_hp as f64 * 100.0 / p.max_hp as f64;
            bool_tri(if below { pct < threshold } else { pct >= threshold })
        }
    }
}

fn energy_state(pet: Option<&PetBattleState>, below: bool, threshold: i32) -> Tri {
    match pet {
        None => Tri::Unknown("no_side".to_string()),
        Some(p) => bool_tri(if below {
            p.energy < threshold
        } else {
            p.energy >= threshold
        }),
    }
}

fn status_state(pet: Option<&PetBattleState>, status: &str, min_stacks: Option<i32>) -> Tri {
    let Some(p) = pet else {
        return Tri::Unknown("no_side".to_string());
    };
    let Some(st) = StatusType::parse(status) else {
        return Tri::Unknown(format!("unknown_status:{status}"));
    };
    let need = min_stacks.unwrap_or(1);
    bool_tri(p.status_stacks(st) >= need)
}

fn opponent_side_index(side_idx: usize) -> Option<usize> {
    match side_idx {
        0 => Some(1),
        1 => Some(0),
        _ => None,
    }
}

fn devotion_type_from_name(name: &str) -> Option<DevotionType> {
    match name {
        "doze" => Some(DevotionType::Doze),
        "power" => Some(DevotionType::Power),
        "cocoon" => Some(DevotionType::Cocoon),
        "bind" => Some(DevotionType::Bind),
        "combo" => Some(DevotionType::Combo),
        _ => None,
    }
}

/// 奉献层数阈值：`any` = 全部类型合计层数；其余按规范类型（合并历史别名）。
fn devotion_state(side: Option<&BattleSide>, devotion: &str, value: i32) -> Tri {
    let Some(side) = side else {
        return Tri::Unknown("no_side".to_string());
    };
    if devotion == "any" {
        return bool_tri(side.total_devotion_stacks() >= value);
    }
    let Some(t) = devotion_type_from_name(devotion) else {
        return Tri::Unknown(format!("unknown_devotion:{devotion}"));
    };
    bool_tri(side.devotion_stacks(t) >= value)
}

/// 精灵名匹配（精确或去掉形态后缀「·…」后的种名一致）。
fn pet_name_matches(spec_name: &str, wanted: &str) -> bool {
    let w = wanted.trim();
    if w.is_empty() {
        return false;
    }
    if spec_name == w {
        return true;
    }
    let base = spec_name.split('·').next().unwrap_or(spec_name);
    base == w
}

fn opponent_active_pet_state(state: &BattleState, side_idx: usize, wanted: &str) -> Tri {
    let Some(side) = opponent_side_index(side_idx).and_then(|i| state.sides.get(i)) else {
        return Tri::Unknown("no_side".to_string());
    };
    let pet = side.current_pet();
    if pet.is_placeholder {
        return Tri::Unknown("opponent_active_placeholder".to_string());
    }
    bool_tri(pet_name_matches(&pet.spec.name, wanted))
}

fn opponent_has_pet_state(state: &BattleState, side_idx: usize, wanted: &str) -> Tri {
    let Some(side) = opponent_side_index(side_idx).and_then(|i| state.sides.get(i)) else {
        return Tri::Unknown("no_side".to_string());
    };
    let mut has_placeholder = false;
    for p in &side.pets {
        if p.is_placeholder {
            has_placeholder = true;
            continue;
        }
        if pet_name_matches(&p.spec.name, wanted) {
            return Tri::True;
        }
    }
    if has_placeholder {
        Tri::Unknown("opponent_team_unrevealed".to_string())
    } else {
        Tri::False
    }
}

fn eval_expr(expr: &ConditionExpr, state: &BattleState, side_idx: usize, legal: &[BattleAction]) -> Tri {
    match expr {
        ConditionExpr::AllOf { items } => {
            let mut unknown: Option<String> = None;
            for item in items {
                match eval_expr(item, state, side_idx, legal) {
                    Tri::False => return Tri::False,
                    Tri::True => {}
                    Tri::Unknown(reason) => {
                        if unknown.is_none() {
                            unknown = Some(reason);
                        }
                    }
                }
            }
            unknown.map(Tri::Unknown).unwrap_or(Tri::True)
        }
        ConditionExpr::AnyOf { items } => {
            let mut unknown: Option<String> = None;
            for item in items {
                match eval_expr(item, state, side_idx, legal) {
                    Tri::True => return Tri::True,
                    Tri::False => {}
                    Tri::Unknown(reason) => {
                        if unknown.is_none() {
                            unknown = Some(reason);
                        }
                    }
                }
            }
            unknown.map(Tri::Unknown).unwrap_or(Tri::False)
        }
        ConditionExpr::Not { item } => match eval_expr(item, state, side_idx, legal) {
            Tri::True => Tri::False,
            Tri::False => Tri::True,
            Tri::Unknown(reason) => Tri::Unknown(reason),
        },
        ConditionExpr::SelfHpPctBelow { value } => hp_pct_state(current_pet(state, side_idx), true, *value),
        ConditionExpr::SelfHpPctAtLeast { value } => hp_pct_state(current_pet(state, side_idx), false, *value),
        ConditionExpr::OpponentHpPctBelow { value } => hp_pct_state(opponent_pet(state, side_idx), true, *value),
        ConditionExpr::OpponentHpPctAtLeast { value } => hp_pct_state(opponent_pet(state, side_idx), false, *value),
        ConditionExpr::SelfEnergyBelow { value } => energy_state(current_pet(state, side_idx), true, *value),
        ConditionExpr::SelfEnergyAtLeast { value } => energy_state(current_pet(state, side_idx), false, *value),
        ConditionExpr::OpponentEnergyBelow { value } => energy_state(opponent_pet(state, side_idx), true, *value),
        ConditionExpr::OpponentEnergyAtLeast { value } => energy_state(opponent_pet(state, side_idx), false, *value),
        ConditionExpr::SelfHasStatus { status, min_stacks } => {
            status_state(current_pet(state, side_idx), status, *min_stacks)
        }
        ConditionExpr::OpponentHasStatus { status, min_stacks } => {
            status_state(opponent_pet(state, side_idx), status, *min_stacks)
        }
        ConditionExpr::TurnAtMost { value } => bool_tri(state.turn <= *value),
        ConditionExpr::TurnAtLeast { value } => bool_tri(state.turn >= *value),
        ConditionExpr::SelfDevotionAtLeast { devotion, value } => {
            devotion_state(state.sides.get(side_idx), devotion, *value)
        }
        ConditionExpr::OpponentDevotionAtLeast { devotion, value } => devotion_state(
            opponent_side_index(side_idx).and_then(|i| state.sides.get(i)),
            devotion,
            *value,
        ),
        ConditionExpr::OpponentActivePet { name } => opponent_active_pet_state(state, side_idx, name),
        ConditionExpr::OpponentHasPet { name } => opponent_has_pet_state(state, side_idx, name),
        ConditionExpr::SelfDefenseSkillReady => {
            let Some(side) = state.sides.get(side_idx) else {
                return Tri::Unknown("no_side".to_string());
            };
            let skills = side.current_pet().runtime_skills();
            let ready = legal.iter().any(|a| match a {
                BattleAction::UseSkill { skill_index, .. } => {
                    skills.get(*skill_index).map(|s| s.is_defense()).unwrap_or(false)
                }
                _ => false,
            });
            bool_tri(ready)
        }
        ConditionExpr::OpponentExpectedAttack | ConditionExpr::OpponentExpectedStatus => {
            Tri::Unknown("predictive_condition_unobservable".to_string())
        }
        ConditionExpr::Unresolved => Tri::Unknown("condition_unresolved".to_string()),
    }
}

/// 条件三值求值（先过可信门：inferred/unresolved 不得执行，返回 Unknown 显式跳过）。
pub fn eval_when(
    when: &ConditionWhen,
    state: &BattleState,
    side_idx: usize,
    legal: &[BattleAction],
) -> Tri {
    if !when.status.is_trusted() {
        return Tri::Unknown(format!("condition_untrusted:{}", when.status.as_str()));
    }
    if contains_unresolved(&when.expr) {
        return Tri::Unknown("condition_unresolved".to_string());
    }
    eval_expr(&when.expr, state, side_idx, legal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parse_valid_and_reject_invalid() {
        let ok = parse_team_when(&json!({
            "text": "有盾就点盾",
            "status": "inferred",
            "expr": {"kind": "self_defense_skill_ready"}
        }))
        .expect("合法条件");
        assert_eq!(ok.status, ConditionStatus::Inferred);
        assert_eq!(ok.expr, ConditionExpr::SelfDefenseSkillReady);

        // explicit + 预测类 → 拒收
        assert!(parse_team_when(&json!({
            "text": "预计对手出攻击",
            "status": "explicit",
            "expr": {"kind": "opponent_expected_attack"}
        }))
        .is_err());
        // 未知 kind / 未知字段 / 越界值 / 文本超长
        assert!(parse_team_when(&json!({"text":"x","status":"explicit","expr":{"kind":"nope"}})).is_err());
        assert!(parse_team_when(&json!({"text":"x","status":"explicit","expr":{"kind":"self_defense_skill_ready","foo":1}})).is_err());
        assert!(parse_team_when(&json!({"text":"x","status":"explicit","expr":{"kind":"self_hp_pct_below","value":101}})).is_err());
        assert!(parse_team_when(&json!({"text":"x".repeat(201),"status":"unresolved","expr":{"kind":"unresolved"}})).is_err());
        // 状态与 expr 一致性
        assert!(parse_team_when(&json!({"text":"x","status":"unresolved","expr":{"kind":"self_defense_skill_ready"}})).is_err());
        assert!(parse_team_when(&json!({
            "text":"x","status":"confirmed",
            "expr":{"kind":"all_of","items":[{"kind":"unresolved"}]}
        }))
        .is_err());
    }

    #[test]
    fn invalid_from_raw_marks_unresolved() {
        let w = ConditionWhen::invalid_from_raw(&json!({"text": "原文条件", "status": "explicit"}));
        assert_eq!(w.text, "原文条件");
        assert_eq!(w.status, ConditionStatus::Unresolved);
        assert_eq!(w.expr, ConditionExpr::Unresolved);
    }

    fn v17_test_state() -> BattleState {
        use battle_core::models::battle_pet_spec::BattlePetSpec;
        let pet = |name: &str, slot: usize, placeholder: bool| {
            let mut spec = BattlePetSpec::default();
            spec.id = format!("{name}_{slot}");
            spec.name = name.to_string();
            let mut p = PetBattleState::new(spec, slot as i32 + 1, 100, 10, 10);
            p.is_placeholder = placeholder;
            p
        };
        let mut s0 = BattleSide::default();
        s0.pets = vec![pet("雪影娃娃", 0, false)];
        let mut s1 = BattleSide::default();
        s1.pets = vec![pet("陨星虫", 0, false), pet("花衣蝶", 1, false)];
        BattleState {
            sides: vec![s0, s1],
            turn: 1,
            ..Default::default()
        }
    }

    fn confirmed(expr: ConditionExpr) -> ConditionWhen {
        ConditionWhen {
            text: "测试条件".to_string(),
            status: ConditionStatus::Confirmed,
            expr,
            options: None,
        }
    }

    #[test]
    fn v17_when_options_parse_validate_and_ignored_by_eval() {
        // 合法：带候选（含 expr=null「不是条件」）；引擎求值忽略 options
        let ok = parse_team_when(&json!({
            "text": "遇虫队同行",
            "status": "unresolved",
            "expr": {"kind": "unresolved"},
            "options": [
                {"label": "对手队伍里有花衣蝶", "expr": {"kind": "opponent_has_pet", "name": "花衣蝶"}},
                {"label": "不是条件，只是打法说明", "expr": null}
            ]
        }))
        .expect("带 options 的 when 应合法");
        assert_eq!(ok.options.as_ref().map(|v| v.len()), Some(2));
        assert!(ok.options.as_ref().unwrap()[1].expr.is_none());

        // 引擎求值只看 expr/status，不受 options 影响
        let mut state = v17_test_state();
        state.turn = 2;
        let with_opts = parse_team_when(&json!({
            "text": "开局",
            "status": "confirmed",
            "expr": {"kind": "turn_at_most", "value": 1},
            "options": [{"label": "前 1 回合", "expr": {"kind": "turn_at_most", "value": 1}}]
        }))
        .unwrap();
        assert_eq!(eval_when(&with_opts, &state, 0, &[]), Tri::False);

        // 非法：空数组 / 超 4 项 / label 空 / 未知键 / expr 缺失 / 选项 expr 为 unresolved / 内嵌未知 kind
        for bad in [
            json!({"text":"x","status":"unresolved","expr":{"kind":"unresolved"},"options":[]}),
            json!({"text":"x","status":"unresolved","expr":{"kind":"unresolved"},"options":[
                {"label":"a","expr":null},{"label":"b","expr":null},{"label":"c","expr":null},
                {"label":"d","expr":null},{"label":"e","expr":null}]}),
            json!({"text":"x","status":"unresolved","expr":{"kind":"unresolved"},"options":[{"label":"  ","expr":null}]}),
            json!({"text":"x","status":"unresolved","expr":{"kind":"unresolved"},"options":[{"label":"a","expr":null,"foo":1}]}),
            json!({"text":"x","status":"unresolved","expr":{"kind":"unresolved"},"options":[{"label":"a"}]}),
            json!({"text":"x","status":"unresolved","expr":{"kind":"unresolved"},"options":[{"label":"a","expr":{"kind":"unresolved"}}]}),
            json!({"text":"x","status":"unresolved","expr":{"kind":"unresolved"},"options":[{"label":"a","expr":{"kind":"turn_at_most","value":0}}]}),
        ] {
            assert!(parse_team_when(&bad).is_err(), "应拒收: {bad}");
        }
    }

    #[test]
    fn v17_new_kinds_parse_and_validate() {
        for raw in [
            json!({"text":"开局","status":"inferred","expr":{"kind":"turn_at_most","value":1}}),
            json!({"text":"三回合后","status":"inferred","expr":{"kind":"turn_at_least","value":3}}),
            json!({"text":"奉献够了","status":"inferred","expr":{"kind":"self_devotion_at_least","devotion":"combo","value":3}}),
            json!({"text":"对面奉献","status":"inferred","expr":{"kind":"opponent_devotion_at_least","devotion":"any","value":2}}),
            json!({"text":"对面场上花衣蝶","status":"inferred","expr":{"kind":"opponent_active_pet","name":"花衣蝶"}}),
            json!({"text":"对面有花衣蝶","status":"inferred","expr":{"kind":"opponent_has_pet","name":"花衣蝶"}}),
        ] {
            assert!(parse_team_when(&raw).is_ok(), "应通过: {raw}");
        }
        for raw in [
            json!({"text":"x","status":"inferred","expr":{"kind":"turn_at_most","value":0}}),
            json!({"text":"x","status":"inferred","expr":{"kind":"turn_at_most","value":100}}),
            json!({"text":"x","status":"inferred","expr":{"kind":"turn_at_most","value":1.5}}),
            json!({"text":"x","status":"inferred","expr":{"kind":"turn_at_most","value":1,"foo":1}}),
            json!({"text":"x","status":"inferred","expr":{"kind":"self_devotion_at_least","devotion":"nope","value":1}}),
            json!({"text":"x","status":"inferred","expr":{"kind":"self_devotion_at_least","devotion":"combo","value":0}}),
            json!({"text":"x","status":"inferred","expr":{"kind":"opponent_active_pet","name":"  "}}),
            json!({"text":"x","status":"inferred","expr":{"kind":"opponent_has_pet","name":"x".repeat(41)}}),
            json!({"text":"x","status":"inferred","expr":{"kind":"opponent_has_pet","name":"花衣蝶","family_id":1}}),
        ] {
            assert!(parse_team_when(&raw).is_err(), "应拒收: {raw}");
        }
    }

    #[test]
    fn v17_new_kinds_eval() {
        let mut state = v17_test_state();
        let legal: Vec<BattleAction> = vec![];
        // 回合
        assert_eq!(
            eval_when(&confirmed(ConditionExpr::TurnAtMost { value: 1 }), &state, 0, &legal),
            Tri::True
        );
        assert_eq!(
            eval_when(&confirmed(ConditionExpr::TurnAtLeast { value: 2 }), &state, 0, &legal),
            Tri::False
        );
        state.turn = 3;
        assert_eq!(
            eval_when(&confirmed(ConditionExpr::TurnAtMost { value: 1 }), &state, 0, &legal),
            Tri::False
        );
        // 奉献层数（己方 combo=3；合计 3；对手 power=2）
        state.sides[0].devotions.insert(DevotionType::Combo, 3);
        state.sides[1].devotions.insert(DevotionType::Power, 2);
        assert_eq!(
            eval_when(
                &confirmed(ConditionExpr::SelfDevotionAtLeast { devotion: "combo".into(), value: 3 }),
                &state,
                0,
                &legal
            ),
            Tri::True
        );
        assert_eq!(
            eval_when(
                &confirmed(ConditionExpr::SelfDevotionAtLeast { devotion: "combo".into(), value: 4 }),
                &state,
                0,
                &legal
            ),
            Tri::False
        );
        assert_eq!(
            eval_when(
                &confirmed(ConditionExpr::SelfDevotionAtLeast { devotion: "any".into(), value: 3 }),
                &state,
                0,
                &legal
            ),
            Tri::True
        );
        assert_eq!(
            eval_when(
                &confirmed(ConditionExpr::OpponentDevotionAtLeast { devotion: "power".into(), value: 2 }),
                &state,
                0,
                &legal
            ),
            Tri::True
        );
        assert_eq!(
            eval_when(
                &confirmed(ConditionExpr::OpponentDevotionAtLeast { devotion: "combo".into(), value: 1 }),
                &state,
                0,
                &legal
            ),
            Tri::False
        );
        // 对手精灵（对手当前场上=陨星虫，队伍含花衣蝶）
        assert_eq!(
            eval_when(&confirmed(ConditionExpr::OpponentActivePet { name: "陨星虫".into() }), &state, 0, &legal),
            Tri::True
        );
        assert_eq!(
            eval_when(&confirmed(ConditionExpr::OpponentActivePet { name: "花衣蝶".into() }), &state, 0, &legal),
            Tri::False
        );
        assert_eq!(
            eval_when(&confirmed(ConditionExpr::OpponentHasPet { name: "花衣蝶".into() }), &state, 0, &legal),
            Tri::True
        );
        assert_eq!(
            eval_when(&confirmed(ConditionExpr::OpponentHasPet { name: "不存在".into() }), &state, 0, &legal),
            Tri::False
        );
        // 未揭示占位槽 → Unknown（不猜）
        state.sides[1].pets[1].is_placeholder = true;
        assert!(matches!(
            eval_when(&confirmed(ConditionExpr::OpponentHasPet { name: "花衣蝶".into() }), &state, 0, &legal),
            Tri::Unknown(_)
        ));
        state.sides[1].pets[0].is_placeholder = true;
        assert!(matches!(
            eval_when(&confirmed(ConditionExpr::OpponentActivePet { name: "陨星虫".into() }), &state, 0, &legal),
            Tri::Unknown(_)
        ));
    }
}
