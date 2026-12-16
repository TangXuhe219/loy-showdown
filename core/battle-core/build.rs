//! 引擎规则源码指纹（ADR-487 审计锚 · DBT-AI-003 ②）。
//!
//! ## 当前实际实现效果
//! 构建期递归读取 `core/battle-core/src` 与 `core/damage-core/src` 下全部 `.rs` 文件，
//! 计算 FNV-1a64 指纹并注入编译期环境变量 `LOY_RULES_HASH`（`rules_hash()` 读取）。
//! 算法与 `core/self-play/src/manifest.rs::engine_source_hash` 同源：每文件内容哈希
//! （FNV-1a64）→ 按相对路径排序 → 混合（rel 字节 + 文件哈希小端 8 字节）→ FNV-1a64
//! 输出 16 位十六进制。额外在哈希前把 `\r\n` 规范化为 `\n`——同一 commit 在
//! Windows（CRLF 工作区）/ Linux（LF）构建必须得到同一规则锚（否则跨端对账漂移）；
//! **因此值不与 self-play `engine_source_hash` 逐位相等**（后者直接哈希工作区字节，
//! 无行尾规范化），两者不可互相替代/比较。
//!
//! 不含种子库 / 数据表 / `app_meta.rules_rev`（数据侧版本由 `VersionAnchors.db_hash`
//! 锚定）；源码树始终存在（构建期读取），缺任一源树直接让构建失败（不产出空锚）。

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        h ^= u64::from(*byte);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// 读文件并把 CRLF 规范化为 LF（只动 `\r\n` 两字节序列，其余字节原样保留）。
fn normalized_content(path: &Path) -> std::io::Result<Vec<u8>> {
    let raw = fs::read(path)?;
    if raw.windows(2).all(|w| w != b"\r\n") {
        return Ok(raw);
    }
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'\r' && raw.get(i + 1) == Some(&b'\n') {
            out.push(b'\n');
            i += 2;
        } else {
            out.push(raw[i]);
            i += 1;
        }
    }
    Ok(out)
}

fn collect_rs(root: &Path, dir: &Path, out: &mut Vec<(String, u64)>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_rs(root, &path, out)?;
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            println!("cargo:rerun-if-changed={}", path.display());
            let bytes = normalized_content(&path)?;
            out.push((rel, fnv1a64(&bytes)));
        }
    }
    Ok(())
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let roots = [
        manifest_dir.join("src"),
        manifest_dir.join("../damage-core/src"),
    ];
    let mut files: Vec<(String, u64)> = Vec::new();
    for root in &roots {
        if !root.is_dir() {
            panic!("rules_hash: 规则源树缺失：{}", root.display());
        }
        println!("cargo:rerun-if-changed={}", root.display());
        collect_rs(root, root, &mut files).expect("rules_hash: 读取规则源树失败");
    }
    if files.is_empty() {
        panic!("rules_hash: 规则源树无 .rs 文件");
    }
    // 与 self-play `manifest::engine_source_hash` 同排序 / 混杂算法（相对各自根的 rel 升序；
    // 稳定排序保持 battle-core → damage-core 的同名文件顺序）。
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for (rel, file_hash) in files {
        for byte in rel.as_bytes() {
            h ^= u64::from(*byte);
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        for byte in file_hash.to_le_bytes() {
            h ^= u64::from(byte);
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    println!("cargo:rustc-env=LOY_RULES_HASH={h:016x}");
}
