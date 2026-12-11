//! battle-ai 构建脚本：剧本域内嵌资产的「有则嵌、无则 stub」单点。
//!
//! ## 为什么需要它（2026-12-12 用户拍板「公开仓 V1 不给资产 + 代码开关降级」）
//! `assets/` **不在** `tools/opensource/sync_public.py` 的 `CODE_DIRS`
//! （android/desktop/core/packages/tools/scripts）里 ⇒ 公开仓树内没有
//! `assets/seed_data/gamescript_{library,goal_vocab}.json`。若 `skeleton.rs` 直接
//! `include_str!("../../assets/...")`，公开仓编译必然失败。
//!
//! 本脚本把「资产是否在树内」收敛为一个构建期判定：
//! - **两件都在** ⇒ 原样拷进 `OUT_DIR`，`GAMESCRIPT_ASSETS=full`（私有仓常态）；
//! - **任一缺失** ⇒ 写入空表 stub，`GAMESCRIPT_ASSETS=stub`（公开仓常态）。
//!
//! 代码侧只 include `OUT_DIR` 里的文件，于是同一份 Rust 在两棵树都编得过；
//! stub 状态下 `skeleton.rs::assets_available() == false`，冷启动种子显式为空、
//! `project_steps` 对任何 goal 显式 `Err`（L1-019：缺口显式，禁猜）。
//!
//! **不做成 cargo feature**：公开/私有共用同一个 `Cargo.toml`，「默认开」会让
//! 公开 CI 编译失败、「默认关」会让私有测试默认降级——feature 默认值无法按树区分，
//! 而构建期文件存在性可以。
//!
//! 测试公开路径：`LOY_GAMESCRIPT_ASSETS=stub cargo test -p battle-ai`（强制 stub，
//! 免去搬文件）。脚本自身不产生任何产物入库（stub 只写 `OUT_DIR`）。

use std::env;
use std::fs;
use std::path::PathBuf;

/// (文件名, stub 内容)。stub 必须能被对应 schema 正常解析（空集），
/// 这样 `GamescriptLibraryTable::embedded()` 不会 panic，只表现为空表。
const ASSETS: [(&str, &str); 2] = [
    (
        "gamescript_library.json",
        r#"{"entries":[]}"#,
    ),
    (
        "gamescript_goal_vocab.json",
        // 空 goals：project_steps 必 Err("词表无此 goal")，cold_start_seeds 零种子。
        r#"{"vocab_version":"stub-no-assets","goals":[]}"#,
    ),
];

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    // core/battle-ai → 仓库根
    let seed_dir = manifest_dir.join("../../assets/seed_data");

    // 测试口子：强制 stub（公开仓路径不必搬文件即可复现）。
    let force_stub = env::var("LOY_GAMESCRIPT_ASSETS")
        .map(|v| v.eq_ignore_ascii_case("stub"))
        .unwrap_or(false);

    let mut all_present = true;
    for (name, stub) in ASSETS {
        let src = seed_dir.join(name);
        let dst = out_dir.join(name);
        match fs::read(&src) {
            Ok(bytes) if !force_stub => {
                fs::write(&dst, bytes).expect("写 OUT_DIR 资产副本失败");
                // 仅资产在树内时声明（缺失路径会让 cargo 视作「每次都可能变」⇒ 公开树
                // 永久重编 build script；公开树本就没有该文件，无需监视）。
                println!("cargo:rerun-if-changed={}", src.display());
            }
            _ => {
                all_present = false;
                fs::write(&dst, stub).expect("写 OUT_DIR stub 失败");
            }
        }
    }
    println!("cargo:rerun-if-env-changed=LOY_GAMESCRIPT_ASSETS");
    println!(
        "cargo:rustc-env=GAMESCRIPT_ASSETS={}",
        if all_present { "full" } else { "stub" }
    );
}
