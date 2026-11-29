//! 内嵌数据表：技能功能标签 / 特性标签 / 形态基础数据（ADR-368）。
//!
//! 生成物（禁止手改）：
//! - `data/skill_tags.json` ← `tools/lineup/gen_skill_tags.py`
//! - `data/trait_tags.json` ← `tools/lineup/gen_trait_tags.py`
//! - `data/form_base_stats.json` ← `tools/lineup/gen_form_base_stats.py`
//!
//! 实现效果：首次访问时惰性解析一次（`OnceLock`），之后只读；解析失败降级为空表，
//! 由上层写 `data_quality`，不 panic（L1-019 显式留空）。

use std::collections::HashMap;
use std::sync::OnceLock;

use serde::Deserialize;

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SkillTagEntry {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub bucket: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub power: i64,
    #[serde(default)]
    pub cost: i64,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub hits: i32,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub type_name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct TraitConditionEntry {
    /// `ally_fainted` / `enemy_status_stacks` / `enemy_mark_stacks` / `ally_skill_type` /
    /// `weather` / `turn_threshold` / `self_hp_below` / `team_type_count`
    #[serde(default)]
    pub kind: String,
    /// `self` / `ally` / `enemy` / `field` / `battle` / `team`
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct TraitTagEntry {
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub numbers: HashMap<String, f64>,
    #[serde(default)]
    pub conditional: bool,
    #[serde(default)]
    pub conditions: Vec<TraitConditionEntry>,
    /// `ready` / `needs_setup` / `late_game` / `unknown`
    #[serde(default)]
    pub readiness: String,
    /// `enabler` / `payoff` / `support` / `unknown`
    #[serde(default)]
    pub role: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct FormBaseEntry {
    #[serde(default)]
    pub pet_name: String,
    #[serde(default)]
    pub form_name: String,
    #[serde(default)]
    pub types: Vec<String>,
    #[serde(default)]
    pub base_stats: BaseStatsEntry,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BaseStatsEntry {
    #[serde(default)]
    pub hp: i64,
    #[serde(default)]
    pub attack: i64,
    #[serde(default)]
    pub magic_attack: i64,
    #[serde(default)]
    pub defense: i64,
    #[serde(default)]
    pub magic_defense: i64,
    #[serde(default)]
    pub speed: i64,
}

#[derive(Debug, Default, Deserialize)]
struct SkillFile {
    #[serde(default)]
    by_uid: HashMap<String, SkillTagEntry>,
}

#[derive(Debug, Default, Deserialize)]
struct TraitFile {
    #[serde(default)]
    traits: HashMap<String, TraitTagEntry>,
}

#[derive(Debug, Default, Deserialize)]
struct FormFile {
    #[serde(default)]
    forms: HashMap<String, FormBaseEntry>,
}

static SKILL_TAGS: OnceLock<HashMap<String, SkillTagEntry>> = OnceLock::new();
/// 技能名 → uid（快照/测试里可能只有名字没有 uid；重名时保留首个，避免随机漂移）。
static SKILL_UID_BY_NAME: OnceLock<HashMap<String, String>> = OnceLock::new();
static TRAIT_TAGS: OnceLock<HashMap<String, TraitTagEntry>> = OnceLock::new();
static FORM_BASE: OnceLock<HashMap<String, FormBaseEntry>> = OnceLock::new();

const SKILL_TAGS_JSON: &str = include_str!("../data/skill_tags.json");
const TRAIT_TAGS_JSON: &str = include_str!("../data/trait_tags.json");
const FORM_BASE_JSON: &str = include_str!("../data/form_base_stats.json");

fn skill_table() -> &'static HashMap<String, SkillTagEntry> {
    SKILL_TAGS.get_or_init(|| {
        serde_json::from_str::<SkillFile>(SKILL_TAGS_JSON)
            .map(|f| f.by_uid)
            .unwrap_or_default()
    })
}

fn trait_table() -> &'static HashMap<String, TraitTagEntry> {
    TRAIT_TAGS.get_or_init(|| {
        serde_json::from_str::<TraitFile>(TRAIT_TAGS_JSON)
            .map(|f| f.traits)
            .unwrap_or_default()
    })
}

fn form_table() -> &'static HashMap<String, FormBaseEntry> {
    FORM_BASE.get_or_init(|| {
        serde_json::from_str::<FormFile>(FORM_BASE_JSON)
            .map(|f| f.forms)
            .unwrap_or_default()
    })
}

pub fn skill_entry(uid: &str) -> Option<&'static SkillTagEntry> {
    if uid.is_empty() {
        return None;
    }
    skill_table().get(uid)
}

fn skill_name_index() -> &'static HashMap<String, String> {
    SKILL_UID_BY_NAME.get_or_init(|| {
        let mut out = HashMap::new();
        for (uid, entry) in skill_table() {
            if !entry.name.is_empty() {
                out.entry(entry.name.clone()).or_insert_with(|| uid.clone());
            }
        }
        out
    })
}

pub fn skill_tags(uid: &str) -> &'static [String] {
    skill_entry(uid).map(|e| e.tags.as_slice()).unwrap_or(&[])
}

/// 输入驱动的标签查找：有 uid 按 uid，否则按名（广场快照/测试常只有名）。
pub fn skill_tags_or_empty(uid: &str, name: &str) -> &'static [String] {
    if !uid.is_empty() {
        let by_uid = skill_tags(uid);
        if !by_uid.is_empty() {
            return by_uid;
        }
    }
    skill_tags_by_name(name)
}

/// 按技能名取标签（仅用于没有 uid 的输入；正常产品链路优先用 [`skill_tags`]）。
pub fn skill_tags_by_name(name: &str) -> &'static [String] {
    skill_name_index()
        .get(name)
        .and_then(|uid| skill_entry(uid))
        .map(|e| e.tags.as_slice())
        .unwrap_or(&[])
}

pub fn skill_has_tag(uid: &str, tag: &str) -> bool {
    skill_tags(uid).iter().any(|t| t == tag)
}

pub fn trait_entry(name: &str) -> Option<&'static TraitTagEntry> {
    if name.is_empty() {
        return None;
    }
    trait_table().get(name)
}

pub fn trait_tags(name: &str) -> &'static [String] {
    trait_entry(name).map(|e| e.tags.as_slice()).unwrap_or(&[])
}

pub fn trait_has_tag(name: &str, tag: &str) -> bool {
    trait_tags(name).iter().any(|t| t == tag)
}

pub fn trait_readiness(name: &str) -> &'static str {
    trait_entry(name)
        .map(|e| e.readiness.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
}

pub fn trait_role(name: &str) -> &'static str {
    trait_entry(name)
        .map(|e| e.role.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
}

pub fn trait_conditions(name: &str) -> &'static [TraitConditionEntry] {
    trait_entry(name)
        .map(|e| e.conditions.as_slice())
        .unwrap_or(&[])
}

pub fn form_entry(uid: &str) -> Option<&'static FormBaseEntry> {
    if uid.is_empty() {
        return None;
    }
    form_table().get(uid)
}

/// 遍历内嵌形态表（环境速度分位/形态校验用）。
pub fn form_iter() -> impl Iterator<Item = (&'static String, &'static FormBaseEntry)> {
    form_table().iter()
}

/// 内嵌表规模（自检/测试用）。
pub fn table_sizes() -> (usize, usize, usize) {
    (skill_table().len(), trait_table().len(), form_table().len())
}
