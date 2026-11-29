//! 术语表产物模型（`voice_terms/v1`）。
//!
//! 术语表由 `voice_terms_gen` 从数据包生成、随仓库版本化；运行时只读。
//! 三条硬约束：
//! 1. **只收中文可读写法**：英文标识（`BuffType.poison` / `ATK+`）对口述识别无意义且
//!    白占预算，生成期过滤；
//! 2. **`text` 唯一**：同一个写法只留一条（不同 kind 撞名时保留权重最高者）——提示词按
//!    `text` 拼串，重复只会浪费 token；
//! 3. **`canonical` 为归一预留**：`text` 是用户可能说出的写法，`canonical` 是权威名。
//!    本批只用于提示词；转写后归一（同音回写）在 P3 落，届时不需要改本结构。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// 术语表契约版本（写入 `schema`；消费端按此分流）。
pub const VOICE_TERMS_SCHEMA: &str = "voice_terms/v1";

/// 术语类别。决定上下文优先级之外的兜底排序（机制词 > 技能 > 特性 > 精灵名）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TermKind {
    /// 精灵（家族名 / 形态名 / 用户俗称）
    Pet,
    /// 技能名
    Skill,
    /// 特性名
    Trait,
    /// 机制词：印记 / 增益 / 减益 / 天气（来自 `term_glossaries`）
    Mechanic,
    /// 指代不明但确实会说的词（本批仅作占位，生成器未使用）
    Other,
}

impl TermKind {
    /// 生成产物里 `counts` 的键名（与 serde 名称一致，避免两套拼写）。
    pub fn as_str(self) -> &'static str {
        match self {
            TermKind::Pet => "pet",
            TermKind::Skill => "skill",
            TermKind::Trait => "trait",
            TermKind::Mechanic => "mechanic",
            TermKind::Other => "other",
        }
    }
}

/// 一条术语。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceTerm {
    /// 口述里可能出现的写法（简体中文）。提示词只拼这个字段。
    pub text: String,
    /// 归一后的权威名（同 `text` 时表示「写法即权威名」）。空串按 `text` 处理。
    #[serde(default)]
    pub canonical: String,
    pub kind: TermKind,
    /// 生成期权重：仅用于**同优先级内**的排序（越高越先占预算）。
    #[serde(default)]
    pub weight: u32,
}

impl VoiceTerm {
    pub fn new(text: impl Into<String>, kind: TermKind, weight: u32) -> Self {
        let text = text.into();
        Self {
            canonical: text.clone(),
            text,
            kind,
            weight,
        }
    }

    /// 归一目标：`canonical` 为空时回落 `text`（空串是旧产物/手写表的合法输入）。
    pub fn canonical_or_text(&self) -> &str {
        if self.canonical.is_empty() {
            &self.text
        } else {
            &self.canonical
        }
    }

    /// 字符数（不是字节数——预算按字符估 token）。
    pub fn char_len(&self) -> usize {
        self.text.chars().count()
    }
}

/// 产物来源指纹（可追溯：这批术语是从哪个数据包版本生成的）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GlossarySource {
    /// 数据包 `manifest.json` 的 `build_id`（缺省时为空串：手写数据包也可能没有）
    #[serde(default)]
    pub data_package_build: String,
    /// 数据包 `pack_version`
    #[serde(default)]
    pub data_package_version: String,
    /// 生成时间（UTC，ISO8601）——只作留痕，**不参与任何判据**
    #[serde(default)]
    pub generated_at: String,
    /// 各类别条数（`pet` / `skill` / `trait` / `mechanic` / `other`）
    #[serde(default)]
    pub counts: BTreeMap<String, usize>,
    /// 是否合并了别名快照（`GET /api/aliases`），以及合并条数
    #[serde(default)]
    pub aliases_merged: usize,
}

/// 术语表（构建期产物）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Glossary {
    pub schema: String,
    pub source: GlossarySource,
    pub terms: Vec<VoiceTerm>,
}

impl Glossary {
    pub fn new(source: GlossarySource, mut terms: Vec<VoiceTerm>) -> Self {
        // 去重按 `text`：保留权重最高者；权重相同保留先出现者（生成器按固定顺序 push，
        // 因此产物可复现）。排序固定为（kind, text），避免 HashMap 迭代序污染 diff。
        let mut best: BTreeMap<String, VoiceTerm> = BTreeMap::new();
        for term in terms.drain(..) {
            match best.get(&term.text) {
                Some(prev) if prev.weight >= term.weight => {}
                _ => {
                    best.insert(term.text.clone(), term);
                }
            }
        }
        let mut terms: Vec<VoiceTerm> = best.into_values().collect();
        terms.sort_by(|a, b| (a.kind, &a.text).cmp(&(b.kind, &b.text)));

        let mut counts: BTreeMap<String, usize> = BTreeMap::new();
        for term in &terms {
            *counts.entry(term.kind.as_str().to_string()).or_insert(0) += 1;
        }
        let mut source = source;
        source.counts = counts;

        Self {
            schema: VOICE_TERMS_SCHEMA.to_string(),
            source,
            terms,
        }
    }

    pub fn len(&self) -> usize {
        self.terms.len()
    }

    pub fn is_empty(&self) -> bool {
        self.terms.is_empty()
    }

    /// 按 `text` 精确查（大小写敏感、不做繁简归一——术语表本身已按简体生成）。
    pub fn get(&self, text: &str) -> Option<&VoiceTerm> {
        self.terms.iter().find(|t| t.text == text)
    }

    pub fn to_json_pretty(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string_pretty(self)
    }

    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }
}
