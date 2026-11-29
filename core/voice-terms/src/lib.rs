//! 语音术语表与 ASR 提示词构建（ADR-297 P2「决策时刻短语音采集」）。
//!
//! ## 实际实现效果
//! - [`glossary::Glossary`]：**术语表单一真相源产物**（序列化形态 `voice_terms/v1`），由
//!   `voice_terms_gen` 从数据包（`pets.json` / `skills.json` / `term_glossaries.json`）+
//!   可选别名快照生成，随仓库版本化（和 `protocol-wire/data/pet_conf_names.json` 同性质）。
//! - [`select::build_prompt`]：给定本局上下文（双方在场 / 我方队 / 敌方已揭示 / 已见技能 /
//!   焦点机制词 / 用户别名），在 token 预算（+ 形态字符上限）内挑术语并渲染注入串。
//! - [`select::PromptStyle`]：两种注入形态——**热词通道**（默认，空格词表）与**散文前文**
//!   （无热词通道的引擎兜底）。形态选择有实测依据，见下「退化悬崖」。
//! - [`token::estimate_prompt_tokens`]：token 估算——真实 `large-v3` tokenizer 实测校准，
//!   300+ 组术语包上**过估 p95 ≈ 15%、欠估最大 3 token**（见模块文档）。
//!
//! ## 退化悬崖（本 crate 最重要的一条经验，2026-11-06 实测）
//! Whisper 的 `initial_prompt` 是**前文**，不是关键词列表：把几十个词用「、」串成长串喂进去，
//! 到 58 字左右会整段退化成「请不吝点赞 订阅 转发 打赏支持…」这类**重复幻觉**（一旦退化，
//! 整段录音的转写全丢）。同一批词改成**空格分隔走热词通道**，134 字仍稳定且命中最高。
//! 因此：**默认热词通道**；散文形态只作兼容路径且字符上限 80（119 字已实测退化）。
//! 词表顺序也据此定：优先级高的排前面——热词通道超长时引擎保留**头部**。
//!
//! ## 为什么是「热词表 + 注入」而不是别的
//! 碎片口述里高频出现精灵名 / 技能名 / 效果名（「迪莫」「十层星陨印记」），通用中文 ASR
//! 对这类专名必错；Whisper 侧可用的术语偏置只有前文/热词两条通道，没有真正的加权 API。
//! 因此正确做法是：把这局的专名组织成词表，按引擎能力注入，长度受 Whisper 硬上限约束
//! （448/2 = 224 token）——**预算打包不是优化，是硬约束**。
//!
//! ## 为什么在 Rust Core（而不是各端各写一份）
//! 同一个术语表/同一批上下文，Android 与 Windows 必须挑出同一份 prompt，否则同一句话
//! 在两端的识别结果不同、数据集不可横向比较（L1-016 / L1-018）。本 crate 是纯函数，
//! 零 IO / 零平台依赖，可脱机单测（L2-004），将来经 FFI / WASM 导出给各端调用。
//!
//! ## 边界（本 crate 不做什么）
//! - **不做识别本身**：ASR 引擎（faster-whisper / whisper.cpp）不在本 crate，本 crate 只产
//!   `initial_prompt` 字符串；
//! - **不做转写后归一**：`canonical` 字段为归一预留（同音/近音回写权威名），本批不实现；
//! - **不读数据库 / 网络**：术语表是构建期 JSON 产物，别名快照由调用方传入（L1-013）。
//!
//! ✅ 符合 L1-001 / L1-002 / L1-013 / L1-016 / L1-018 / L2-004 / L2-015。

#![forbid(unsafe_code)]

pub mod glossary;
pub mod select;
pub mod token;

pub use glossary::{Glossary, GlossarySource, TermKind, VoiceTerm, VOICE_TERMS_SCHEMA};
pub use select::{
    build_prompt, ContextRole, PromptContext, PromptSelection, PromptStyle, SelectedTerm,
};
pub use token::{
    estimate_prompt_tokens, estimate_text_tokens, DEFAULT_PROMPT_MAX_TOKENS,
    WHISPER_PROMPT_TOKEN_LIMIT,
};

#[cfg(test)]
mod tests;
