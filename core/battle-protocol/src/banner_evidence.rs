//! 横幅施放证据 × 名字判定（ADR-210 §3.3 / ADR-211）——**跨端单一真相源**。
//!
//! 背景：未收录技能的名字只能来自"人看到的横幅原文"（如
//! `先距的加油蟹使出了會4加油！` × 同秒施放 `7160380`）。这条规则回答一个问题：
//! **横幅尾段能否为某个名字作证**（⇒ tier=evidence），还是只能算手打（tier=manual）。
//!
//! 为什么放协议契约 crate：桌面（Tauri）与 Android（UniFFI）都要做同一判断，
//! 规则必须逐字一致（L1-016 / L2-011），禁止两端各写一份。本模块**纯函数无 IO**，
//! 证据提取（「使出了」之后的尾段）仍留在各端 UI 层（它依赖各端 OCR 文本形态）。
//!
//! 判定口径（宁缺勿错——错配会把 tier 抬高，等于给错名发通行证）：
//! 1. 归一（去空白与收尾标点）后**尾段包含名字** ⇒ 命中（`有4加油` ⊃ `加油`）；
//! 2. 否则字符级相似度 ≥ 0.6 且长度差 ≤ 2 ⇒ 命中（`有2效预防` vs `有效预防` = 1 删字）；
//! 3. 其余一律不命中。
//!
//! ✅ 符合 L1-016（规则单点）、L2-004（纯函数可单测）、L2-011（禁跨端第二份实现）

/// tier 取值：当刻横幅原文可复核。
pub const TIER_EVIDENCE: &str = "evidence";
/// tier 取值：无证据 / 证据不匹配（纯手打，**不得**进全服聚合候选面）。
pub const TIER_MANUAL: &str = "manual";

/// 证据归一：去空白与收尾标点（OCR 常把「。」「！」读进名字段）。
pub fn normalize_evidence_text(s: &str) -> String {
    s.chars()
        .filter(|c| {
            !c.is_whitespace()
                && !matches!(c, '！' | '!' | '。' | '，' | ',' | '、' | '~' | '～' | '…')
        })
        .collect()
}

/// 字符级编辑距离（中文名短串，DP 开销可忽略）。
pub fn levenshtein_chars(a: &[char], b: &[char]) -> usize {
    if a == b {
        return 0;
    }
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for i in 1..=a.len() {
        cur[0] = i;
        for j in 1..=b.len() {
            let cost = if a[i - 1] == b[j - 1] { 0 } else { 1 };
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()]
}

/// 名字 × 横幅尾段证据判定（纯函数）。空串一律不命中。
pub fn skill_name_evidence_match(tail: &str, name: &str) -> bool {
    let t = normalize_evidence_text(tail);
    let n = normalize_evidence_text(name);
    if t.is_empty() || n.is_empty() {
        return false;
    }
    if t.contains(&n) {
        return true;
    }
    let (tc, nc): (Vec<char>, Vec<char>) = (t.chars().collect(), n.chars().collect());
    if tc.len().abs_diff(nc.len()) > 2 {
        return false;
    }
    let max_len = tc.len().max(nc.len()) as f64;
    if max_len == 0.0 {
        return false;
    }
    (1.0 - levenshtein_chars(&tc, &nc) as f64 / max_len) >= 0.6
}

/// 由证据派生 tier（两端写侧共用同一入口）：
/// 无尾段 / 空名 / 不匹配 ⇒ [`TIER_MANUAL`]；命中 ⇒ [`TIER_EVIDENCE`]。
pub fn derive_skill_name_tier(tail: Option<&str>, name: &str) -> &'static str {
    match tail {
        Some(tail) if skill_name_evidence_match(tail, name) => TIER_EVIDENCE,
        _ => TIER_MANUAL,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 实机 2026-10-09 05:29:32 三帧横幅尾段（OCR 噪声）必须能证明「加油」。
    #[test]
    fn match_handles_ocr_noise() {
        assert!(skill_name_evidence_match("有4加油", "加油"));
        assert!(skill_name_evidence_match("會4加油！", "加油"));
        assert!(skill_name_evidence_match("有4加油", " 加油 "));
        assert!(skill_name_evidence_match("有2效预防", "有效预防"));
        assert!(skill_name_evidence_match("加油", "加油"));
        // 反例：不得给错名发通行证。
        assert!(!skill_name_evidence_match("有4加油", "滚雪球"));
        assert!(!skill_name_evidence_match("滚雪球", "加油"));
        assert!(!skill_name_evidence_match("", "加油"));
        assert!(!skill_name_evidence_match("有4加油", ""));
        assert!(!skill_name_evidence_match("有4加油", "加油鸭鸭鸭"));
    }

    #[test]
    fn tier_derivation() {
        assert_eq!(derive_skill_name_tier(Some("有4加油"), "加油"), TIER_EVIDENCE);
        assert_eq!(derive_skill_name_tier(Some("有4加油"), "滚雪球"), TIER_MANUAL);
        assert_eq!(derive_skill_name_tier(None, "加油"), TIER_MANUAL);
        assert_eq!(derive_skill_name_tier(Some("   "), "加油"), TIER_MANUAL);
    }
}
