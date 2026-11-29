//! P1.5 影子批次 CLI：真实对局动作流 JSONL → `ShadowReport`（+ 可选一致性闸）。
//!
//! 用法：
//! ```text
//! cargo run -p battle-ai --example intent_shadow -- <input.jsonl> \
//!   [--window 2] [--params r_params.json] [--fixture fixture_report.json] [--out out.json]
//! ```
//!
//! 输入：**每行一个批次**（批次 = k 条逐动作观测）：
//! ```json
//! {"actions":[{"bucket":"A1","available":["A1","A2","A11"]},
//!             {"bucket":"A11","available":["A1","A11"]}]}
//! ```
//! - `bucket` 必填（A1..A11；A11=聚能，按 S-3(d) 不入模板证据）；
//! - `available` 省略 = 全动作可用（**降级口径**：真实日志缺合法集时用；须在报告注明）。
//!
//! 输出：`ShadowReport` JSON（逐批 R/τ_eff/N_eff/perplexity/k/ρ 饱和/Σw⁰/分档键），
//! `--fixture` 时额外打印 `compare_shadow` 一致性闸（KS≤0.10、均值差≤0.20σ）。

use std::fs;
use std::io::{BufRead, BufReader};

use battle_ai::perception::intent::calibration::FixtureConfig;
use battle_ai::perception::intent::gate::RGateParams;
use battle_ai::perception::intent::{
    compare_shadow, run_shadow, ActionBucket, ObservedAction, ShadowConfig, ShadowReport,
    BUCKET_COUNT,
};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct BatchLine {
    actions: Vec<ActionLine>,
}

#[derive(Debug, Deserialize)]
struct ActionLine {
    bucket: ActionBucket,
    /// 省略 = 全动作可用（降级口径，缺真实合法集时用）
    #[serde(default)]
    available: Option<Vec<ActionBucket>>,
}

fn main() {
    let mut args = std::env::args().skip(1);
    let input = args.next().unwrap_or_else(|| {
        eprintln!("用法: intent_shadow <input.jsonl> [--window 2] [--params p.json] [--fixture f.json] [--out o.json]");
        std::process::exit(2);
    });
    let mut window: Option<usize> = Some(2);
    let mut params_path: Option<String> = None;
    let mut fixture_path: Option<String> = None;
    let mut out_path: Option<String> = None;
    while let Some(a) = args.next() {
        match a.as_str() {
            "--window" => {
                let v = args.next().expect("--window 需要数值");
                window = if v == "none" { None } else { Some(v.parse().expect("window 非法")) };
            }
            "--params" => params_path = Some(args.next().expect("--params 需要路径")),
            "--fixture" => fixture_path = Some(args.next().expect("--fixture 需要路径")),
            "--out" => out_path = Some(args.next().expect("--out 需要路径")),
            other => panic!("未知参数 {other}"),
        }
    }

    let file = fs::File::open(&input).expect("输入 JSONL 打开失败");
    let mut batches: Vec<Vec<ObservedAction>> = Vec::new();
    for (lineno, line) in BufReader::new(file).lines().enumerate() {
        let line = line.expect("读取失败");
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let parsed: BatchLine = serde_json::from_str(line)
            .unwrap_or_else(|e| panic!("第 {} 行 JSON 非法: {e}", lineno + 1));
        let mut actions = Vec::with_capacity(parsed.actions.len());
        for a in parsed.actions {
            let mut available = [true; BUCKET_COUNT];
            if let Some(list) = a.available {
                available = [false; BUCKET_COUNT];
                for b in list {
                    available[b.index()] = true;
                }
            }
            actions.push(ObservedAction { bucket: a.bucket, available });
        }
        batches.push(actions);
    }

    let params: Option<RGateParams> = params_path.map(|p| {
        serde_json::from_str(&fs::read_to_string(&p).expect("params 读取失败"))
            .expect("params JSON 非法（需 mu/c/sigma2/kappa）")
    });
    let fixture: Option<ShadowReport> = fixture_path.map(|p| {
        serde_json::from_str(&fs::read_to_string(&p).expect("fixture 读取失败"))
            .expect("fixture JSON 非法（需 ShadowReport）")
    });

    let cfg = ShadowConfig { window_batches: window, ..ShadowConfig::default() };
    let report = run_shadow(&batches, &FixtureConfig::default(), params.as_ref(), &cfg);
    let json = serde_json::to_string_pretty(&report).expect("序列化失败");
    if let Some(out) = out_path {
        fs::write(&out, json + "\n").expect("输出写入失败");
        eprintln!("ShadowReport 写入 {out}");
    } else {
        println!("{json}");
    }
    eprintln!(
        "[shadow] batches={} t_total={} t_evidence={} window={:?}",
        report.n_batches(),
        report.final_t(),
        report.final_t_evidence(),
        window
    );

    if let Some(f) = fixture {
        let c = compare_shadow(&report, &f);
        eprintln!("[consistency] pass={} （阈值 KS≤0.10 且均值差≤0.20σ）", c.pass);
        for row in &c.rows {
            eprintln!(
                "  {:<12} KS={:.3} mean_diff={:.2}σ pass={}",
                row.metric, row.ks, row.mean_diff_sigma, row.pass
            );
        }
        if !c.pass {
            std::process::exit(1);
        }
    }
}
