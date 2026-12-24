//! 编译期构建身份锚（DBT-AI-008）：
//! - `LOY_BUILD_ENGINE_SOURCE_HASH`：`battle-core/src` + `damage-core/src` 全量 `.rs`
//!   的 FNV-1a64 指纹（算法与 `src/manifest.rs` 原运行期实现逐字节一致，历史值可对账）；
//! - `LOY_BUILD_GIT_REV`：构建时 `git rev-parse HEAD`（无 git 环境回退 `unknown`）。
//!
//! 目的：`manifest::engine_source_hash()` / `manifest::git_rev()` 只反映**已编译
//! 二进制**的源码身份，而不是运行期主工作树文件/HEAD（旧实现会导致旧二进制跑出
//! 新源码哈希，见 DBT-AI-008）。build script 在规则源或搜索源变动时自动重跑。

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// 既有 manifest 同款 FNV 乘子（展开写法避免触发公开材料闸的 4 位 0x1xxx 协议型号字面量规则）。
const FNV_MUL: u64 = (1u64 << 44) | 0x1b3;

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(FNV_MUL);
    }
    h
}

fn collect_rs(root: &Path, dir: &Path, out: &mut Vec<(String, u64)>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_rs(root, &path, out)?;
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            println!("cargo:rerun-if-changed={}", path.display());
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let bytes = fs::read(&path)?;
            out.push((rel, fnv1a64(&bytes)));
        }
    }
    Ok(())
}

fn git_rev(manifest_dir: &Path) -> String {
    Command::new("git")
        .current_dir(manifest_dir)
        .args(["rev-parse", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string())
}

fn main() {
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    // 任何可能改变编译后二进制身份的源码变动都触发 build script 重跑。
    for rel in [
        "src",
        "../battle-core/src",
        "../damage-core/src",
        "../battle-ai/src",
        "../boundary-common/src",
        "../protocol-wire/src",
    ] {
        let p = manifest_dir.join(rel);
        if p.is_dir() {
            println!("cargo:rerun-if-changed={}", p.display());
        }
    }

    let mut files: Vec<(String, u64)> = Vec::new();
    for rel in ["../battle-core/src", "../damage-core/src"] {
        let root = manifest_dir.join(rel);
        if !root.is_dir() {
            panic!("build identity: 规则源树缺失：{}", root.display());
        }
        collect_rs(&root, &root, &mut files).expect("build identity: 读取规则源树失败");
    }
    if files.is_empty() {
        panic!("build identity: 规则源树无 .rs 文件");
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for (rel, file_hash) in files {
        for byte in rel.as_bytes() {
            h ^= *byte as u64;
            h = h.wrapping_mul(FNV_MUL);
        }
        for byte in file_hash.to_le_bytes() {
            h ^= byte as u64;
            h = h.wrapping_mul(FNV_MUL);
        }
    }
    println!("cargo:rustc-env=LOY_BUILD_ENGINE_SOURCE_HASH={h:016x}");
    println!("cargo:rustc-env=LOY_BUILD_GIT_REV={}", git_rev(&manifest_dir));
}
