//! 上下文选择 + 预算打包 + `initial_prompt` 渲染。
//!
//! ## 实际实现效果
//! 输入：术语表 + 本局上下文；输出：一段 ≤ 预算的 prompt，以及**完整的取舍账**
//! （入选了哪些词、各自的优先级来源、因预算丢了几个候选）。取舍账不是调试福利——
//! 「为什么这个词没进去」必须能回答，否则调参只能靠猜（L1-019 禁止静默）。
//!
//! ## 优先级（唯一实现，改这里就改全部端行为）
//! 数字本身不重要，**相对次序**才是语义。次序依据是「碎片口述里最可能被说到的词」：
//!
//! | 层级 | 值 | 为什么排这里 |
//! |---|---|---|
//! | [`ContextRole::Focus`] | 1000 | 调用方点名的本回合机制词（如当前印记 / 天气），确定性最高 |
//! | [`ContextRole::Extra`] | 950 | 用户别名 / 手工补词：用户自己的说法命中率最高 |
//! | [`ContextRole::ActivePet`] | 900 | 双方在场精灵——口述里出现频率最高的专名 |
//! | [`ContextRole::MyPet`] | 800 | 我方队内其余（换人决策会说到） |
//! | [`ContextRole::EnemyPet`] | 780 | 敌方已揭示（未揭示的不进 prompt：说了也是猜） |
//! | [`ContextRole::RevealedSkill`] | 600 | 已见技能名 |
//! | [`ContextRole::RevealedTrait`] | 550 | 已见特性名 |
//! | [`ContextRole::Mechanic`] | 500 | 机制词兜底（按生成期权重：真实名词 + 描述频次） |
//! | [`ContextRole::Skill`] | 300 | 技能名兜底 |
//! | [`ContextRole::Trait`] | 250 | 特性名兜底 |
//!
//! 同层级内按术语表 `weight` 降序，再按**字符数升序**（同预算塞更多词），最后按 `text`
//! 升序——全序且确定，保证同一输入在任何端、任何运行得到**逐字相同**的 prompt。

use crate::glossary::{Glossary, TermKind};
use crate::token::{estimate_prompt_tokens, DEFAULT_PROMPT_MAX_TOKENS};

/// 候选术语在本次选择中的角色（决定优先级，见模块文档）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextRole {
    Focus,
    Extra,
    ActivePet,
    MyPet,
    EnemyPet,
    RevealedSkill,
    RevealedTrait,
    Mechanic,
    Skill,
    Trait,
}

impl ContextRole {
    pub fn priority(self) -> u32 {
        match self {
            ContextRole::Focus => 1000,
            ContextRole::Extra => 950,
            ContextRole::ActivePet => 900,
            ContextRole::MyPet => 800,
            ContextRole::EnemyPet => 780,
            ContextRole::RevealedSkill => 600,
            ContextRole::RevealedTrait => 550,
            ContextRole::Mechanic => 500,
            ContextRole::Skill => 300,
            ContextRole::Trait => 250,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ContextRole::Focus => "focus",
            ContextRole::Extra => "extra",
            ContextRole::ActivePet => "active_pet",
            ContextRole::MyPet => "my_pet",
            ContextRole::EnemyPet => "enemy_pet",
            ContextRole::RevealedSkill => "revealed_skill",
            ContextRole::RevealedTrait => "revealed_trait",
            ContextRole::Mechanic => "mechanic",
            ContextRole::Skill => "skill",
            ContextRole::Trait => "trait",
        }
    }
}

/// prompt 注入形态（**引擎能力差异**，不是口味问题）。
///
/// 实测（ADR-297 §10，large-v3 / 同一段 18s 真机录音，6 个期望专名 / 词级命中）：
/// - [`PromptStyle::Hotwords`]（词表空格连接）：39 / 101 / 134 字均正常，**5/6**（最高），
///   两次复跑逐字一致；超长时引擎保留**头部**，与我们的优先级排序同向；
/// - [`PromptStyle::Prose`]（散文前文）：**带引导语** 71 字正常、115 字曾正常、
///   **119 字退化成「请不吝点赞 订阅 转发…」**；**裸顿号长串 58 字即退化**（首轮实测）。
///
/// 因此默认走热词通道；没有热词通道的引擎（如 whisper.cpp 只有 `--prompt`）走散文形态，
/// 且必须带引导语 + 守住 [`PromptStyle::PROSE_CHAR_CAP`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromptStyle {
    /// 热词通道：`词1 词2 词3`（空格分隔，无引导语、无句号）
    #[default]
    Hotwords,
    /// 散文前文：`口述中可能出现的游戏术语：词1、词2、词3。`
    Prose,
}

impl PromptStyle {
    /// 散文形态的字符上限（**实测边界，不是拍的**）：
    /// 71 字正常、115 字曾正常、**119 字退化**（同一条录音，输出「请不吝点赞 订阅 转发…」）。
    /// 取 80 留安全边际——散文形态本身是「引擎没有热词通道」时的兼容路径，不是默认。
    pub const PROSE_CHAR_CAP: usize = 80;

    /// 引导语：不是装饰——实测无引导语的裸顿号长串会退化，带引导语到 115 字仍正常。
    pub const PROSE_LEAD: &'static str = "口述中可能出现的游戏术语：";

    pub fn as_str(self) -> &'static str {
        match self {
            PromptStyle::Hotwords => "hotwords",
            PromptStyle::Prose => "prose",
        }
    }

    /// 该形态的字符上限（`None` = 只受 token 预算约束）。
    pub fn char_cap(self) -> Option<usize> {
        match self {
            PromptStyle::Hotwords => None,
            PromptStyle::Prose => Some(Self::PROSE_CHAR_CAP),
        }
    }

    /// 渲染：空列表返回 `None`（**不产出空串**——空 prompt 与「没有 prompt」必须可区分）。
    pub fn render(self, terms: &[&str]) -> Option<String> {
        if terms.is_empty() {
            return None;
        }
        Some(match self {
            PromptStyle::Hotwords => terms.join(" "),
            PromptStyle::Prose => format!("{}{}。", Self::PROSE_LEAD, terms.join("、")),
        })
    }

    /// 渲染后的字符数（含引导语与分隔符），用于字符上限判定。
    pub fn rendered_chars(self, terms: &[&str]) -> usize {
        self.render(terms).map(|s| s.chars().count()).unwrap_or(0)
    }
}

/// 本局上下文。字段全部可选——**空上下文也有定义好的行为**（退化为「机制词兜底」，
/// 这正是首轮 A/B 里手写词表在做的事，只是自动生成）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PromptContext {
    /// 双方当前在场（我方 1 + 敌方 1）
    #[serde(default)]
    pub active_pets: Vec<String>,
    /// 我方队伍全部（含在场）
    #[serde(default)]
    pub my_pets: Vec<String>,
    /// 敌方**已揭示**的名字（协议名单 / 视觉确认到的那几只）
    #[serde(default)]
    pub enemy_pets: Vec<String>,
    /// 已见到的技能名
    #[serde(default)]
    pub revealed_skills: Vec<String>,
    /// 已见到的特性名
    #[serde(default)]
    pub revealed_traits: Vec<String>,
    /// 本回合焦点机制词（印记 / 天气 / 关键 buff）——由调用方从局面取
    #[serde(default)]
    pub focus_terms: Vec<String>,
    /// 用户别名 / 手工补词（不在术语表里的也会入选）
    #[serde(default)]
    pub extra_terms: Vec<String>,
    /// token 预算（默认 [`DEFAULT_PROMPT_MAX_TOKENS`]；上限见
    /// [`crate::token::WHISPER_PROMPT_TOKEN_LIMIT`]）
    #[serde(default = "default_max_tokens")]
    pub max_tokens: usize,
    /// 注入形态（默认热词通道；引擎无热词通道时改 [`PromptStyle::Prose`]）
    #[serde(default)]
    pub style: PromptStyle,
}

fn default_max_tokens() -> usize {
    DEFAULT_PROMPT_MAX_TOKENS
}

impl Default for PromptContext {
    fn default() -> Self {
        Self {
            active_pets: Vec::new(),
            my_pets: Vec::new(),
            enemy_pets: Vec::new(),
            revealed_skills: Vec::new(),
            revealed_traits: Vec::new(),
            focus_terms: Vec::new(),
            extra_terms: Vec::new(),
            max_tokens: DEFAULT_PROMPT_MAX_TOKENS,
            style: PromptStyle::default(),
        }
    }
}

/// 入选术语（把「它为什么在」写进结果）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SelectedTerm {
    pub text: String,
    pub canonical: String,
    pub kind: TermKind,
    pub role: ContextRole,
    pub weight: u32,
    /// 该写法是否存在于术语表（`false` = 上下文里带进来的未知词，例如未收录的俗称）
    pub in_glossary: bool,
}

/// 选择结果（含取舍账）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PromptSelection {
    /// 直接可喂给 Whisper `initial_prompt` 的字符串（空上下文 + 空术语表时为 `None`）
    pub prompt: Option<String>,
    pub terms: Vec<SelectedTerm>,
    /// 估算 token（不是真实 token 数，见 [`crate::token`]）
    pub est_tokens: usize,
    pub max_tokens: usize,
    /// 候选中因预算落选的条数（按优先级从低到高丢）
    pub dropped: usize,
    /// 实际使用的注入形态
    pub style: PromptStyle,
}

impl PromptSelection {
    pub fn texts(&self) -> Vec<&str> {
        self.terms.iter().map(|t| t.text.as_str()).collect()
    }
}

struct Candidate {
    text: String,
    canonical: String,
    kind: TermKind,
    role: ContextRole,
    weight: u32,
    in_glossary: bool,
}

/// 按上下文在预算内挑术语并渲染 prompt。
///
/// 排序全序且确定（见模块文档）；同一 `text` 只保留优先级最高的一次出现。
pub fn build_prompt(glossary: &Glossary, ctx: &PromptContext) -> PromptSelection {
    let max_tokens = ctx.max_tokens.min(crate::token::WHISPER_PROMPT_TOKEN_LIMIT);
    let mut candidates: Vec<Candidate> = Vec::new();

    // 1) 调用方显式给的词（焦点机制词 / 用户别名）：不在术语表里也收，标注 in_glossary=false
    push_context_terms(&mut candidates, glossary, &ctx.focus_terms, ContextRole::Focus);
    push_context_terms(&mut candidates, glossary, &ctx.extra_terms, ContextRole::Extra);

    // 2) 本局精灵（在场 > 我方队 > 敌方已揭示）
    push_context_terms(&mut candidates, glossary, &ctx.active_pets, ContextRole::ActivePet);
    push_context_terms(&mut candidates, glossary, &ctx.my_pets, ContextRole::MyPet);
    push_context_terms(&mut candidates, glossary, &ctx.enemy_pets, ContextRole::EnemyPet);

    // 3) 已见技能 / 特性
    push_context_terms(
        &mut candidates,
        glossary,
        &ctx.revealed_skills,
        ContextRole::RevealedSkill,
    );
    push_context_terms(
        &mut candidates,
        glossary,
        &ctx.revealed_traits,
        ContextRole::RevealedTrait,
    );

    // 4) 兜底：术语表按类别灌入（优先级低，只有预算还有余才进）
    for term in &glossary.terms {
        let role = match term.kind {
            TermKind::Mechanic => ContextRole::Mechanic,
            TermKind::Skill => ContextRole::Skill,
            TermKind::Trait => ContextRole::Trait,
            // 精灵名不做全库兜底：493 个名字里与本局无关的占绝大多数，灌进去只会挤掉
            // 本局真正的词（宁可空着，也不拿无关名字污染 prompt，L1-019）
            TermKind::Pet | TermKind::Other => continue,
        };
        candidates.push(Candidate {
            text: term.text.clone(),
            canonical: term.canonical_or_text().to_string(),
            kind: term.kind,
            role,
            weight: term.weight,
            in_glossary: true,
        });
    }

    // 同一写法只留优先级最高的一条（先按偏好排序，再首次出现即采用）
    candidates.sort_by(candidate_order);
    let mut seen: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let unique: Vec<Candidate> = candidates
        .into_iter()
        .filter(|c| !c.text.is_empty() && seen.insert(c.text.clone()))
        .collect();

    // 贪心打包：逐个加入并**重估整串**（不能对单条累加，见 crate::token）；
    // 同时守住形态字符上限（散文形态的长串会触发幻觉，见 [`PromptStyle`]）
    let char_cap = ctx.style.char_cap();
    let mut chosen: Vec<Candidate> = Vec::new();
    let mut dropped = 0usize;
    for cand in unique {
        chosen.push(cand);
        let texts: Vec<&str> = chosen.iter().map(|c| c.text.as_str()).collect();
        let over_tokens = estimate_prompt_tokens(&texts) > max_tokens;
        let over_chars = char_cap
            .map(|cap| ctx.style.rendered_chars(&texts) > cap)
            .unwrap_or(false);
        if over_tokens || over_chars {
            chosen.pop();
            dropped += 1;
        }
    }

    let terms: Vec<SelectedTerm> = chosen
        .into_iter()
        .map(|c| SelectedTerm {
            text: c.text,
            canonical: c.canonical,
            kind: c.kind,
            role: c.role,
            weight: c.weight,
            in_glossary: c.in_glossary,
        })
        .collect();

    let texts: Vec<&str> = terms.iter().map(|t| t.text.as_str()).collect();
    let prompt = ctx.style.render(&texts);
    let est_tokens = if texts.is_empty() {
        0
    } else {
        estimate_prompt_tokens(&texts)
    };

    PromptSelection {
        prompt,
        terms,
        est_tokens,
        max_tokens,
        dropped,
        style: ctx.style,
    }
}

/// 旧接口保留：默认热词形态（`词1 词2`）。散文形态请用 [`PromptStyle::render`]。
pub fn render_prompt(terms: &[&str]) -> String {
    PromptStyle::Hotwords.render(terms).unwrap_or_default()
}

fn push_context_terms(
    candidates: &mut Vec<Candidate>,
    glossary: &Glossary,
    texts: &[String],
    role: ContextRole,
) {
    for raw in texts {
        let text = raw.trim();
        if text.is_empty() {
            continue;
        }
        match glossary.get(text) {
            Some(term) => candidates.push(Candidate {
                text: term.text.clone(),
                canonical: term.canonical_or_text().to_string(),
                kind: term.kind,
                role,
                weight: term.weight,
                in_glossary: true,
            }),
            None => candidates.push(Candidate {
                text: text.to_string(),
                canonical: text.to_string(),
                kind: TermKind::Other,
                role,
                // 未知词按类别给一个中性权重：它比「术语表里同类词」更该进（用户真的这么说了）
                weight: 1,
                in_glossary: false,
            }),
        }
    }
}

/// 全序：角色优先级 ↓、权重 ↓、字符数 ↑、文本 ↑（最后一条保证确定性）。
fn candidate_order(a: &Candidate, b: &Candidate) -> std::cmp::Ordering {
    b.role
        .priority()
        .cmp(&a.role.priority())
        .then_with(|| b.weight.cmp(&a.weight))
        .then_with(|| {
            let (ca, cb) = (a.text.chars().count(), b.text.chars().count());
            ca.cmp(&cb)
        })
        .then_with(|| a.text.cmp(&b.text))
}


/// 便捷构造：把逗号/顿号分隔的字符串切成词列表（命令行与各端配置共用的口径）。
pub fn split_terms(raw: &str) -> Vec<String> {
    raw.split(['，', ',', '、', ';', '；', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect()
}
