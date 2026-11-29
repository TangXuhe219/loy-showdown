//! token 预算估算（Whisper `initial_prompt`）。
//!
//! ## 硬上限从哪来
//! Whisper 的文本上下文长度 `n_text_ctx = 448`，`initial_prompt` 只能用其中**一半**，
//! 即 `448 / 2 = 224` token；faster-whisper 在 `transcribe` 里按 `max_length // 2` 截断前导
//! prompt（超长不是报错，是**静默截断**——所以必须自己把预算守住）。
//!
//! ## 估算系数怎么定的（实测，不是拍的）
//! 用真实 `large-v3` tokenizer（`fw-large-v3/tokenizer.json`）对**全量术语表**（1403 条）
//! 与 300 组随机术语包（n = 10/20/30/40）实测：
//!
//! | 口径 | 结果 |
//! |---|---|
//! | 整串 tokens / 字符数 | 1.44 ~ 1.64（p50 ≈ 1.50） |
//! | 单条术语单独编码再累加 | **严重高估约 2×**（BPE 在 `、` 边界上会合并，单条编码吃不到这个便宜） |
//! | 本模块（1.55 × 字符 + 10） | 过估 p95 ≈ 15%，**欠估最大 3 token** |
//!
//! 因此**只能对整串估**，不能对单条累加。3 token 的极端欠估由调用方留的余量吃下：
//! [`crate::select::PromptContext::default`] 的预算默认 220（比硬上限低 4）。
//!
//! ## 已知近似（L1-019 口径）
//! 本估算是**近似量**，不是真实 token 计数（Rust 侧不引 tokenizer，代价与收益不成比例）。
//! 偏差范围已实测登记（±3 token / 过估 15%）；若将来换模型或换 tokenizer，**必须重跑
//! 校准**（`tools/asr/calibrate_token_estimate.py`），否则可能静默超出上限被截断。

/// Whisper `initial_prompt` 的 token 硬上限（`n_text_ctx(448) / 2`）。
pub const WHISPER_PROMPT_TOKEN_LIMIT: usize = 224;

/// 默认预算：比硬上限留 4 token 余量，吸收估算的极端欠估（实测最大 3）。
pub const DEFAULT_PROMPT_MAX_TOKENS: usize = 220;

/// 实测拟合的每字符 token 数（整串口径，见模块文档）。
const TOKENS_PER_CHAR: f64 = 1.55;

/// 固定开销：语言标签 / 特殊符号 / 分隔符边界效应（实测均值）。
const FIXED_OVERHEAD: usize = 10;

/// 估算任意文本的 token 数（整串口径）。
pub fn estimate_text_tokens(text: &str) -> usize {
    let chars = text.chars().count();
    (chars as f64 * TOKENS_PER_CHAR).ceil() as usize + FIXED_OVERHEAD
}

/// 估算「`、` 连接 + 句号结尾」这一形态的 prompt token 数。
///
/// 与 [`crate::select::render_prompt`] 的拼接形态**必须保持一致**：分隔符也算字符。
pub fn estimate_prompt_tokens<S: AsRef<str>>(terms: &[S]) -> usize {
    if terms.is_empty() {
        return 0;
    }
    let chars: usize = terms.iter().map(|t| t.as_ref().chars().count()).sum::<usize>()
        + terms.len().saturating_sub(1) // 「、」分隔符
        + 1; // 结尾「。」
    (chars as f64 * TOKENS_PER_CHAR).ceil() as usize + FIXED_OVERHEAD
}
