//! 稳定哈希（`analysis_id` / 建议指纹）。
//!
//! 实际实现效果：sha256(规范字符串) → 64 位十六进制；三端共用同一 Rust 实现，
//! 不依赖平台哈希（L1-016）。

use sha2::{Digest, Sha256};

pub fn hash_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub fn analysis_id(canonical: &str) -> String {
    format!("sha256:{}", hash_hex(canonical))
}
