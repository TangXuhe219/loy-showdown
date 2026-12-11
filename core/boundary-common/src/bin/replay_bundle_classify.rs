//! 回放包语料分类（**RM 线 1a 层二 · ADR-467**）：一批 `battle_session_replay/v1`
//! 包 → 「可严格重放 / 仅计数域可判 / 不可（缺字段清单）」统计。
//!
//! 用法（与兄弟探针同 stdin JSON 契约）：
//! ```text
//! echo '{"root":"_tmp_replay_gate/corpus_bundles"}' | replay_bundle_classify
//! echo '{"bundles":["a.json","b.json"],"out":"docs/data/x.json"}' | replay_bundle_classify
//! ```
//!
//! 输出 `replay_bundle_classify/v1`：逐局分类 + 字段缺口直方（局数/次数）+ reason 直方。
//! 解析失败逐条登记（不静默跳过）。退出码：0 出报告；2 用法/IO 失败。

use std::io::Read;
use std::path::{Path, PathBuf};

use battle_record::session_replay::SessionReplay;
use boundary_common::replay_classify::{classify, classify_corpus};

const SCHEMA: &str = "replay_bundle_classify/v1";

fn main() {
    let mut buf = String::new();
    if std::io::stdin().read_to_string(&mut buf).is_err() {
        eprintln!("读 stdin 失败");
        std::process::exit(2);
    }
    let req: serde_json::Value = match serde_json::from_str(&buf) {
        Ok(value) => value,
        Err(error) => {
            eprintln!("stdin 不是合法 JSON: {error}");
            std::process::exit(2);
        }
    };

    let paths: Vec<PathBuf> = if let Some(root) = req["root"].as_str() {
        match scan_root(Path::new(root)) {
            Ok(paths) => paths,
            Err(error) => {
                eprintln!("扫描包目录失败（{root}）：{error}");
                std::process::exit(2);
            }
        }
    } else if let Some(list) = req["bundles"].as_array() {
        list.iter()
            .filter_map(|value| value.as_str())
            .map(PathBuf::from)
            .collect()
    } else {
        eprintln!("stdin 缺 root 或 bundles");
        std::process::exit(2);
    };
    if paths.is_empty() {
        eprintln!("待分类包为空（root/bundles 未命中任何 .json）");
        std::process::exit(2);
    }

    let mut classes = Vec::new();
    let mut parse_errors: Vec<serde_json::Value> = Vec::new();
    for path in &paths {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        let raw = match std::fs::read_to_string(path) {
            Ok(raw) => raw,
            Err(error) => {
                parse_errors
                    .push(serde_json::json!({"file": name, "error": format!("读取失败: {error}")}));
                continue;
            }
        };
        match SessionReplay::from_json(&raw) {
            Ok(replay) => classes.push(classify(&replay)),
            Err(error) => {
                parse_errors.push(serde_json::json!({"file": name, "error": error}));
            }
        }
    }

    let classification = classify_corpus(classes);
    let report = serde_json::json!({
        "schema": SCHEMA,
        "bundles_found": paths.len(),
        "bundles_parsed": classification.sessions_total,
        "parse_errors": parse_errors,
        "classification": classification,
    });
    let text = serde_json::to_string_pretty(&report).expect("分类报告序列化不应失败");
    if let Some(out) = req["out"].as_str() {
        if let Err(error) = std::fs::write(out, &text) {
            eprintln!("写报告失败（{out}）：{error}");
            std::process::exit(2);
        }
    }
    println!("{text}");
}

fn scan_root(root: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_file() && path.extension().and_then(|ext| ext.to_str()) == Some("json") {
            out.push(path);
        }
    }
    out.sort();
    Ok(out)
}
