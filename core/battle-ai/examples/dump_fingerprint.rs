//! 颜色指纹 golden 产出入口（Phase 0-4）。
//!
//! 用**生产实现**（`compute_hue_histogram` + `HueHistogramConfig::default()` +
//! `default_frame_masks()`）对 fixture 合成图算一份 12-bin 色相直方图，落为
//! `fingerprint_golden.json`。Python 侧 `verify_fingerprint_golden.py` 读
//! `fingerprint_spec.json` 算一份并与之逐 bin 比对 → 两侧口径漂移必被发现。
//!
//! 为什么 golden 由 Rust 产出：Rust 引擎是识别链路的运行真源，Python（读 spec）
//! 是「被检对象」。若反向（Python 产 golden、Rust 比对），则 Rust 硬编码参数一旦
//! 偏离 spec，只要没人重跑 Python 就不会被发现。
//!
//! ⚠️ 本入口读的是**硬编码默认值**（Phase 2 才改为由 spec codegen 生成），因此
//! golden 里同时记录 `config` / `frame_masks` 快照与 `code_revision`：前者让
//! Python 侧能直接断言「Rust 硬编码 == spec」，后者让 golden 被覆盖后仍可追溯
//! 是「哪份代码产出的」（L1-019 口径可追踪性；同名 JSON 会被重跑覆盖）。
//!
//! 运行：
//! ```text
//! cargo run -p battle-ai --example dump_fingerprint -- <fixture.png> [out.json]
//! # 省略 out.json 时仅把 golden JSON 打到 stdout
//! ```
//!
//! 合规声明：✅ examples 工具，只读生产公开 API，零副作用（除可选 golden 落盘）。

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use battle_ai::image_recognition::{
    compute_hue_histogram, default_frame_masks, HueHistogramConfig,
};
use serde::Serialize;

#[derive(Serialize)]
struct ConfigView {
    bins: usize,
    s_min: f64,
    v_min: f64,
    center_ratio: f64,
}

#[derive(Serialize)]
struct MaskView {
    name: String,
    h_min: f64,
    h_max: f64,
    s_min: f64,
    v_min: f64,
    v_max: f64,
}

#[derive(Serialize)]
struct Golden {
    schema_version: u32,
    /// 产出方式（自描述，便于审计 golden 来源）。
    generator: String,
    /// fixture 文件名（相对路径随环境变化，只记文件名）。
    source_image: String,
    image_width: u32,
    image_height: u32,
    /// 代码修订号（`GIT_REVISION` → `git rev-parse --short HEAD` → `"unknown"`）。
    code_revision: String,
    /// 生产实现的配置快照（当前为硬编码默认值）。
    config: ConfigView,
    /// 生产实现的框架色掩码表快照。
    frame_masks: Vec<MaskView>,
    /// 12-bin L1 归一化色相直方图（golden 主体）。
    histogram: Vec<f64>,
}

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(msg) => {
            eprintln!("[dump_fingerprint] 失败：{msg}");
            ExitCode::from(1)
        }
    }
}

fn run() -> Result<ExitCode, String> {
    let mut args = std::env::args().skip(1);
    let fixture_arg = args
        .next()
        .ok_or_else(|| "用法: dump_fingerprint <fixture.png> [out.json]".to_string())?;
    let out_arg = args.next();
    let fixture_path = PathBuf::from(&fixture_arg);

    let img = image::open(&fixture_path)
        .map_err(|e| format!("解码 fixture 失败 {}: {e}", fixture_path.display()))?;
    let rgba = img.to_rgba8();
    let (width, height) = (rgba.width(), rgba.height());

    let config = HueHistogramConfig::default();
    let masks = default_frame_masks();
    let fp = compute_hue_histogram(rgba.as_raw(), width, height, &config, &masks);

    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.to_path_buf());

    let golden = Golden {
        schema_version: 1,
        generator: "cargo run -p battle-ai --example dump_fingerprint".to_string(),
        source_image: fixture_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        image_width: width,
        image_height: height,
        code_revision: match &repo_root {
            Some(root) => detect_code_revision(root),
            None => "unknown".to_string(),
        },
        config: ConfigView {
            bins: config.bins,
            s_min: config.s_min,
            v_min: config.v_min,
            center_ratio: config.center_ratio,
        },
        frame_masks: masks
            .iter()
            .map(|m| MaskView {
                name: m.name.to_string(),
                h_min: m.h_min,
                h_max: m.h_max,
                s_min: m.s_min,
                v_min: m.v_min,
                v_max: m.v_max,
            })
            .collect(),
        histogram: fp.histogram.iter().map(|v| round6(*v)).collect(),
    };

    let json = serde_json::to_string_pretty(&golden)
        .map_err(|e| format!("序列化 golden 失败: {e}"))?;

    match &out_arg {
        Some(out) => {
            let out_path = PathBuf::from(out);
            std::fs::write(&out_path, format!("{json}\n"))
                .map_err(|e| format!("写 golden 失败 {}: {e}", out_path.display()))?;
            println!(
                "[dump_fingerprint] golden 已落盘: {}（修订 {}，{}×{}，{} bins）",
                out_path.display(),
                golden.code_revision,
                width,
                height,
                config.bins
            );
        }
        None => println!("{json}"),
    }
    Ok(ExitCode::SUCCESS)
}

/// 代码修订号（与 `eval_avatar_form_top1.rs` 同口径）。
///
/// 优先 `GIT_REVISION` 环境变量（CI 注入），其次在工作区执行
/// `git rev-parse --short HEAD`；两者都不可得时返回 `"unknown"`。
fn detect_code_revision(repo_root: &Path) -> String {
    if let Ok(rev) = std::env::var("GIT_REVISION") {
        let rev = rev.trim();
        if !rev.is_empty() {
            return rev.to_string();
        }
    }
    std::process::Command::new("git")
        .arg("rev-parse")
        .arg("--short")
        .arg("HEAD")
        .current_dir(repo_root)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string())
}

fn round6(v: f64) -> f64 {
    (v * 1_000_000.0).round() / 1_000_000.0
}
