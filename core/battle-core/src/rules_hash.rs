//! 编译期引擎规则源码指纹（ADR-487 审计锚 · DBT-AI-003 ②）。
//!
//! 值由 `core/battle-core/build.rs` 在构建期计算：FNV-1a64（`battle-core/src` +
//! `damage-core/src` 全量 `.rs`，CRLF→LF 规范化；算法与 self-play
//! `manifest::engine_source_hash` 同源）→ `LOY_RULES_HASH` 环境变量 → 本函数。
//! 同一 commit 在任意平台构建得到同一值；调用方把它写入
//! `belief_snapshot.identity.rules_hash` / `VersionAnchors.rules_hash`（非空恒真）。
//! 因多做了行尾规范化，**本值不与 self-play `engine_source_hash` 逐位相等**（不可互替）；
//! 数据表 / 种子库版本由 `db_hash` 锚定（两者互补，不混为一谈）。

/// 引擎规则源码指纹（16 位十六进制；恒非空）。
pub fn rules_hash() -> &'static str {
    env!("LOY_RULES_HASH")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_hash_is_stable_16_hex() {
        let h = rules_hash();
        assert_eq!(h.len(), 16, "FNV-1a64 十六进制固定 16 位: {h}");
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()), "必须是十六进制: {h}");
        assert_eq!(h, rules_hash(), "同构建必须稳定");
    }
}
