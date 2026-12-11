//! `gamescript_belief_eval`：标注局信念侧评估（ADR-466 S3 验收，主会话批4）。
//!
//! ## 当前实际实现效果
//! - 消费 `gamescript_eval` 产出的三臂标注局 JSONL（teams header 自带六槽指纹与
//!   member→槽映射），对每局：指纹冷启动种子（authored + mined 合流，D7）→
//!   `generate_with_skeletons` 建信念集 → 剧本方（side 0）动作流按 k（回合）切批
//!   `update_observed` → 逐批记录 top-1 假设与真骨架（authored_snow_v1）后验权重。
//! - **道具动作不进证据流**（D6-补①）：`kind == "resonance_item"` 与 `skipped`
//!   的动作行过滤（JSONL 里 resonance_item 带 bucket 字段属记录便利，不消费）；
//!   takeover 动作保留（接管后的真实行为，信念层无接管概念）。桶缺行的动作跳过
//!   并计数（不猜桶）。
//! - 验收口径（全部带分母）：skeleton 臂 = 前缀窗口（默认前 2 批，S-3(d) 口径）
//!   真骨架 top-1 命中率（TPR 提案值，交用户拍板）；rule / archetype_t1 臂 = 同
//!   窗口「任意骨架 top-1」与「authored top-1」误命中率（FPR 报告值；规划稿
//!   FPR≤5% 锁线是 R 闸开放集量，与此不同量，报告分列禁混）。
//! - 确定性：同 JSONL 同参数逐字节可复现（无 RNG；切批与更新均为确定性）。
//! - 局短于窗口（批数 < window）→ 窗口缩到实际批数并计 `short_window_games`
//!   （不弃局，分母不动）。
//!
//! 复跑：`cargo run -p self-play --bin gamescript_belief_eval -- \
//!   --jsonl-dir docs/evals/gamescript --out docs/evals/gamescript/belief_eval.json`

use std::path::PathBuf;

use clap::Parser;
use serde::Deserialize;
use serde_json::json;

use battle_ai::perception::intent::{
    cold_start_seeds, generate_with_skeletons, ActionBucket, AuthoredSkeleton, BeliefState,
    GeneratorConfig, ObservedAction, OpponentSlot, BUCKET_COUNT,
};

// ─────────────────────────────────────────────────────────────────────────────
// CLI
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Parser)]
#[command(
    name = "gamescript_belief_eval",
    about = "标注局信念侧评估（ADR-466 S3）：指纹冷启动注入 + 逐批贝叶斯 + TPR/FPR 报告",
    version
)]
struct Args {
    /// gamescript_eval 产出目录（games_<arm>.jsonl）。
    #[arg(long, default_value = "docs/evals/gamescript")]
    jsonl_dir: PathBuf,
    /// 逗号分隔的臂（文件名 games_<arm>.jsonl）。
    #[arg(long, default_value = "skeleton,rule,archetype_t1")]
    arms: String,
    /// authored 骨架库文件。
    #[arg(long, default_value = "assets/seed_data/gamescript_authored_v1.json")]
    authored: PathBuf,
    /// 真骨架 id（标注局剧本方执行的 authored 条目）。
    #[arg(long, default_value = "authored_snow_v1")]
    authored_id: String,
    /// 批长 k（回合数，与意图层批次口径一致）。
    #[arg(long, default_value_t = 3)]
    k: usize,
    /// 前缀窗口批数（S-3(d)：只在前 m 批判定并冻结）。
    #[arg(long, default_value_t = 2)]
    window: usize,
    /// 似然平滑（<1 强制）。
    #[arg(long, default_value_t = 0.95)]
    rho: f64,
    /// 冷启动种子上限（假设集总量 N_max=30 锁定内的骨架配额）。
    #[arg(long, default_value_t = 8)]
    max_seeds: usize,
    /// 报告输出（JSON；同名 .md 一并落盘）。
    #[arg(long, default_value = "docs/evals/gamescript/belief_eval.json")]
    out: PathBuf,
}

// ─────────────────────────────────────────────────────────────────────────────
// JSONL 行模型（gamescript_eval 契约）
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
struct JsonlLine {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    game: Option<u32>,
    #[serde(default)]
    seed: Option<u32>,
    #[serde(default)]
    sides: Vec<SideSlots>,
    #[serde(default)]
    turn_rows: Vec<TurnRow>,
}

#[derive(Debug, Deserialize)]
struct SideSlots {
    side: usize,
    #[serde(default)]
    slots: Vec<SlotInfo>,
}

#[derive(Debug, Clone, Deserialize)]
struct SlotInfo {
    slot: usize,
    #[serde(default)]
    name: Option<String>,
    family_id: i64,
    form_id: i64,
    #[serde(default)]
    game_base_conf_id: Option<i64>,
    #[serde(default)]
    instance_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct TurnRow {
    #[serde(default)]
    turn: i32,
    actions: Vec<ActionLine>,
}

#[derive(Debug, Deserialize)]
struct ActionLine {
    side: usize,
    kind: String,
    #[serde(default)]
    bucket: Option<String>,
    #[serde(default)]
    legal_available: Option<Vec<String>>,
}

/// 一局的三段缓冲。
struct GameBuffer {
    game: u32,
    seed: Option<u32>,
    scripted_slots: Vec<SlotInfo>,
    turn_rows: Vec<TurnRow>,
}

// ─────────────────────────────────────────────────────────────────────────────
// 判定结构
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, serde::Serialize)]
struct GameVerdict {
    game: u32,
    seed: Option<u32>,
    n_batches: usize,
    /// 窗口批数 = min(window, n_batches)（短局缩窗如实）。
    window_used: usize,
    /// 逐批 top-1 标签（骨架 label / 模板名·变体）。
    top1_by_batch: Vec<String>,
    /// 逐批 top-1 是否骨架假设。
    top1_is_skeleton_by_batch: Vec<bool>,
    /// 逐批 top-1 是否真骨架（authored）。
    top1_is_true_by_batch: Vec<bool>,
    /// 逐批真骨架后验权重。
    true_weight_by_batch: Vec<f64>,
    top1_is_skeleton_at_window: bool,
    top1_is_true_at_window: bool,
    /// top-1 为骨架但非 authored（mined 误指）。
    top1_is_mined_only_at_window: bool,
    true_weight_at_window: f64,
    /// 本局被过滤的道具动作行数（D6-补①：道具不进 A 字母表证据流）。
    filtered_resonance_lines: usize,
    /// 本局因缺桶被跳过的动作行数（禁猜桶）。
    lines_without_bucket: usize,
}

#[derive(Debug, serde::Serialize)]
struct ArmOutcome {
    arm: String,
    games: usize,
    skipped_fingerprint_incomplete: usize,
    skipped_no_seeds: usize,
    skipped_true_missing: usize,
    short_window_games: usize,
    filtered_resonance_lines: usize,
    lines_without_bucket: usize,
    /// 窗口批的 top-1 标签 → 计数（跨局聚合）。
    top1_hist_window: std::collections::BTreeMap<String, usize>,
    verdicts: Vec<GameVerdict>,
}

#[derive(Debug)]
enum GameOutcome {
    Verdict(Box<GameVerdict>),
    FingerprintIncomplete,
    NoSeeds,
    TrueMissing,
}

// ─────────────────────────────────────────────────────────────────────────────
// 评估核心（无 IO，可单测）
// ─────────────────────────────────────────────────────────────────────────────

fn bucket_index(code: &str) -> Option<usize> {
    let n: usize = code.trim().strip_prefix('A')?.parse().ok()?;
    (n >= 1 && n <= BUCKET_COUNT).then_some(n - 1)
}

fn bucket_from_code(code: &str) -> Option<ActionBucket> {
    use ActionBucket as B;
    Some(match bucket_index(code)? {
        0 => B::HighDamage,
        1 => B::Swift,
        2 => B::NegativeStatus,
        3 => B::SetupBucket,
        4 => B::Buff,
        5 => B::EnergyDenial,
        6 => B::Recovery,
        7 => B::Weather,
        8 => B::SwitchPet,
        9 => B::Other,
        _ => B::Refill,
    })
}

/// 单回合内剧本方证据动作（side 0；道具/跳过不进 A 字母表流，D6-补①）。
/// 返回 (动作, 本回合是否含道具行/缺桶行计数)。
fn chunk_actions(row: &TurnRow, counters: &mut (usize, usize)) -> Vec<ObservedAction> {
    let mut out = Vec::new();
    for a in &row.actions {
        if a.side != 0 || a.kind == "resonance_item" || a.kind == "skipped" {
            if a.side == 0 && a.kind == "resonance_item" {
                counters.0 += 1;
            }
            continue;
        }
        let Some(code) = &a.bucket else {
            counters.1 += 1;
            continue;
        };
        let Some(bucket) = bucket_from_code(code) else {
            counters.1 += 1;
            continue;
        };
        let mut available = [true; BUCKET_COUNT];
        if let Some(legal) = &a.legal_available {
            available = [false; BUCKET_COUNT];
            for c in legal {
                if let Some(i) = bucket_index(c) {
                    available[i] = true;
                }
            }
        }
        out.push(ObservedAction { bucket, available });
    }
    out
}

fn evaluate_game(
    buf: &GameBuffer,
    authored: &[AuthoredSkeleton],
    true_name: &str,
    k: usize,
    window: usize,
    rho: f64,
    max_seeds: usize,
) -> GameOutcome {
    // 指纹：六槽 confId 升序多重集（缺槽显式跳过，不猜——L1-019）。
    let mut fingerprint: Vec<i64> = Vec::with_capacity(6);
    for s in &buf.scripted_slots {
        match s.game_base_conf_id {
            Some(c) => fingerprint.push(c),
            None => return GameOutcome::FingerprintIncomplete,
        }
    }
    if fingerprint.len() != 6 {
        return GameOutcome::FingerprintIncomplete;
    }
    fingerprint.sort_unstable();

    let opponent_slots: Vec<OpponentSlot> = buf
        .scripted_slots
        .iter()
        .map(|s| OpponentSlot {
            family_id: s.family_id as u64,
            form_id: s.form_id as u64,
            slot: s.slot,
        })
        .collect();

    let seeds = cold_start_seeds(&fingerprint, authored, &opponent_slots, max_seeds);
    if seeds.is_empty() {
        return GameOutcome::NoSeeds;
    }
    let generated = generate_with_skeletons(GeneratorConfig::default(), &[], &seeds);
    let mut belief = BeliefState::new(generated.hypotheses);

    // 真骨架假设 id：meta.label == authored name 且 provenance == authored。
    let true_hyp = belief
        .hypotheses()
        .iter()
        .find(|h| {
            h.gamescript
                .as_ref()
                .is_some_and(|m| m.label == true_name && m.provenance == "authored")
        })
        .map(|h| h.id)
        .or_else(|| {
            // name 改名漂移时回退 goal_seq 精确匹配？不——禁猜，直接缺失上报。
            None
        });
    let Some(true_hyp_id) = true_hyp else {
        return GameOutcome::TrueMissing;
    };

    let mut verdict = GameVerdict {
        game: buf.game,
        seed: buf.seed,
        n_batches: 0,
        window_used: 0,
        top1_by_batch: Vec::new(),
        top1_is_skeleton_by_batch: Vec::new(),
        top1_is_true_by_batch: Vec::new(),
        true_weight_by_batch: Vec::new(),
        top1_is_skeleton_at_window: false,
        top1_is_true_at_window: false,
        top1_is_mined_only_at_window: false,
        true_weight_at_window: f64::NAN,
        filtered_resonance_lines: 0,
        lines_without_bucket: 0,
    };

    let mut counters = (0usize, 0usize);
    for chunk in buf.turn_rows.chunks(k) {
        let mut obs = Vec::new();
        for row in chunk {
            obs.extend(chunk_actions(row, &mut counters));
        }
        belief.update_observed(&obs, rho, true);
        verdict.n_batches += 1;

        // 快照：top-1（按 w 降序，tie 取 id 小；布尔当场判定，禁标签反查）。
        let mut alive: Vec<_> = belief.alive().collect();
        alive.sort_by(|a, b| {
            b.w.partial_cmp(&a.w)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.id.cmp(&b.id))
        });
        let top1 = alive.first();
        let (top1_label, top1_is_skel, top1_is_true) = top1
            .map(|h| match h.gamescript.as_ref() {
                Some(m) => (m.label.clone(), true, m.provenance == "authored" && m.label == true_name),
                None => (format!("{}·{:?}", h.template.name(), h.variant), false, false),
            })
            .unwrap_or_else(|| ("<空集>".to_string(), false, false));
        let true_w = belief
            .hypotheses()
            .iter()
            .find(|h| h.id == true_hyp_id)
            .map(|h| h.w)
            .unwrap_or(0.0);
        verdict.top1_by_batch.push(top1_label);
        verdict.top1_is_skeleton_by_batch.push(top1_is_skel);
        verdict.top1_is_true_by_batch.push(top1_is_true);
        verdict.true_weight_by_batch.push(true_w);
    }

    verdict.window_used = window.min(verdict.n_batches);
    let wi = verdict.window_used.saturating_sub(1);
    verdict.top1_is_skeleton_at_window =
        *verdict.top1_is_skeleton_by_batch.get(wi).unwrap_or(&false);
    verdict.top1_is_true_at_window = *verdict.top1_is_true_by_batch.get(wi).unwrap_or(&false);
    verdict.top1_is_mined_only_at_window =
        verdict.top1_is_skeleton_at_window && !verdict.top1_is_true_at_window;
    verdict.true_weight_at_window = *verdict.true_weight_by_batch.get(wi).unwrap_or(&f64::NAN);
    // 跳过计数随局回传（复核 medium 修复：字段恒 0 = 报告失真）。
    verdict.filtered_resonance_lines = counters.0;
    verdict.lines_without_bucket = counters.1;
    GameOutcome::Verdict(Box::new(verdict))
}

/// 解析一臂 JSONL → 臂级结果（核心，无 IO 依赖便于测试）。
fn eval_arm(
    arm: &str,
    jsonl: &str,
    authored: &[AuthoredSkeleton],
    true_name: &str,
    k: usize,
    window: usize,
    rho: f64,
    max_seeds: usize,
) -> Result<ArmOutcome, String> {
    let mut outcome = ArmOutcome {
        arm: arm.to_string(),
        games: 0,
        skipped_fingerprint_incomplete: 0,
        skipped_no_seeds: 0,
        skipped_true_missing: 0,
        short_window_games: 0,
        filtered_resonance_lines: 0,
        lines_without_bucket: 0,
        top1_hist_window: Default::default(),
        verdicts: Vec::new(),
    };

    let mut buf: Option<GameBuffer> = None;
    let mut finalize = |outcome: &mut ArmOutcome, buf: GameBuffer| {
        match evaluate_game(&buf, authored, true_name, k, window, rho, max_seeds) {
            GameOutcome::Verdict(v) => {
                if v.n_batches < window {
                    outcome.short_window_games += 1;
                }
                if let Some(label) = v.top1_by_batch.get(v.window_used.saturating_sub(1)) {
                    *outcome.top1_hist_window.entry(label.clone()).or_insert(0) += 1;
                }
                outcome.games += 1;
                outcome.filtered_resonance_lines += v.filtered_resonance_lines;
                outcome.lines_without_bucket += v.lines_without_bucket;
                outcome.verdicts.push(*v);
            }
            GameOutcome::FingerprintIncomplete => outcome.skipped_fingerprint_incomplete += 1,
            GameOutcome::NoSeeds => outcome.skipped_no_seeds += 1,
            GameOutcome::TrueMissing => outcome.skipped_true_missing += 1,
        }
    };

    for line in jsonl.lines().filter(|l| !l.trim().is_empty()) {
        let parsed: JsonlLine =
            serde_json::from_str(line).map_err(|e| format!("JSONL 行解析失败（{arm}）: {e}"))?;
        match parsed.kind.as_str() {
            "teams" => {
                if let Some(prev) = buf.take() {
                    finalize(&mut outcome, prev);
                }
                let scripted = parsed
                    .sides
                    .iter()
                    .find(|s| s.side == 0)
                    .ok_or_else(|| format!("{arm} teams 行缺 side 0（game={:?}）", parsed.game))?
                    .slots
                    .clone();
                buf = Some(GameBuffer {
                    game: parsed.game.unwrap_or(0),
                    seed: parsed.seed,
                    scripted_slots: scripted,
                    turn_rows: Vec::new(),
                });
            }
            "turns" => {
                let b = buf
                    .as_mut()
                    .ok_or_else(|| format!("{arm} turns 行出现在 teams 之前"))?;
                b.turn_rows.extend(parsed.turn_rows);
            }
            "result" => {
                let b = buf
                    .take()
                    .ok_or_else(|| format!("{arm} result 行出现在 teams 之前"))?;
                finalize(&mut outcome, b);
            }
            other => return Err(format!("{arm} 未知行类型: {other}")),
        }
    }
    if let Some(prev) = buf.take() {
        finalize(&mut outcome, prev);
    }
    Ok(outcome)
}

// ─────────────────────────────────────────────────────────────────────────────
// main 与报告
// ─────────────────────────────────────────────────────────────────────────────

fn main() -> anyhow::Result<()> {
    let args = Args::parse();
    let authored_raw = std::fs::read_to_string(&args.authored)?;
    #[derive(Deserialize)]
    struct AuthoredFile {
        skeletons: Vec<AuthoredSkeleton>,
    }
    let authored: Vec<AuthoredSkeleton> = serde_json::from_str::<AuthoredFile>(&authored_raw)
        .map_err(|e| anyhow::anyhow!("authored 文件解析失败: {e}"))?
        .skeletons;
    let true_name = authored
        .iter()
        .find(|s| s.id == args.authored_id)
        .map(|s| s.name.clone())
        .ok_or_else(|| anyhow::anyhow!("authored id「{}」不在库中", args.authored_id))?;

    let mut arms_report = serde_json::Map::new();
    for arm in args.arms.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let path = args.jsonl_dir.join(format!("games_{arm}.jsonl"));
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| anyhow::anyhow!("读取 {} 失败: {e}", path.display()))?;
        let outcome = eval_arm(
            arm,
            &raw,
            &authored,
            &true_name,
            args.k,
            args.window,
            args.rho,
            args.max_seeds,
        )
        .map_err(anyhow::Error::msg)?;
        arms_report.insert(arm.to_string(), json!(outcome));
    }

    let report = json!({
        "generator_version": generate_with_skeletons(GeneratorConfig::default(), &[], &[]).generator_version,
        "params": {
            "k": args.k,
            "window": args.window,
            "rho": args.rho,
            "max_seeds": args.max_seeds,
            "authored_id": args.authored_id,
            "authored_name": true_name,
        },
        "口径注记": {
            "tpr": "skeleton 臂窗口批真骨架 top-1 命中率（提案值，待用户拍板验收线）",
            "fpr_any_skeleton": "rule/archetype 臂窗口批任意骨架 top-1 占比（报告值；规划稿 FPR≤5% 是 R 闸开放集量，不同口径禁混）",
            "fpr_authored": "rule/archetype 臂窗口批 authored top-1 占比（错剧本误指）",
        },
        "arms": arms_report,
    });

    let out_json = serde_json::to_string_pretty(&report)?;
    if let Some(parent) = args.out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&args.out, &out_json)?;
    let md_path = args.out.with_extension("md");
    std::fs::write(&md_path, render_markdown(&report))?;
    println!("belief_eval 已写出: {} 与 {}", args.out.display(), md_path.display());
    Ok(())
}

fn render_markdown(report: &serde_json::Value) -> String {
    let mut md = String::from("# 标注局信念侧评估（ADR-466 S3 批4）\n\n");
    md.push_str(&format!(
        "- 生成器版本：`{}`；params：{}\n",
        report["generator_version"].as_str().unwrap_or("?"),
        report["params"]
    ));
    md.push_str("- 口径：TPR/FPR 均为窗口批（默认前 2 批）top-1 判定；全部带分母；resonance_item 不进证据流（D6-补①）。\n\n");
    if let Some(arms) = report["arms"].as_object() {
        md.push_str("| 臂 | 局数 | 骨架 top-1(窗口) | authored top-1(窗口) | 短局 | 指纹缺槽跳过 | 过滤道具行 | 缺桶行 |\n|---|---|---|---|---|---|---|---|\n");
        for (arm, v) in arms {
            // 窗口列从逐局判定聚合（ArmOutcome 顶层不另存——单一来源禁复写）。
            let (mut skel, mut tru) = (0usize, 0usize);
            if let Some(verdicts) = v["verdicts"].as_array() {
                for vd in verdicts {
                    if vd["top1_is_skeleton_at_window"].as_bool().unwrap_or(false) {
                        skel += 1;
                    }
                    if vd["top1_is_true_at_window"].as_bool().unwrap_or(false) {
                        tru += 1;
                    }
                }
            }
            md.push_str(&format!(
                "| {arm} | {} | {skel} | {tru} | {} | {} | {} | {} |\n",
                v["games"], v["short_window_games"], v["skipped_fingerprint_incomplete"],
                v["filtered_resonance_lines"], v["lines_without_bucket"]
            ));
        }
        md.push_str("\n## 窗口批 top-1 分布\n\n");
        for (arm, v) in arms {
            md.push_str(&format!("- **{arm}**：{}\n", v["top1_hist_window"]));
        }
        md.push_str("\n## 逐局判定（top1 = 窗口批）\n\n");
        for (arm, v) in arms {
            if let Some(verdicts) = v["verdicts"].as_array() {
                md.push_str(&format!("### {arm}\n\n"));
                for vd in verdicts {
                    let wi = vd["window_used"].as_u64().unwrap_or(1).saturating_sub(1) as usize;
                    let window_top1 = vd["top1_by_batch"]
                        .as_array()
                        .and_then(|a| a.get(wi))
                        .cloned()
                        .unwrap_or_default();
                    let seed_disp = vd["seed"]
                        .as_u64()
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| "-".to_string());
                    md.push_str(&format!(
                        "- game {}（seed {}）：批数 {}，窗口 {}，top1={}，authored命中={}，真骨架权重 {:.4}\n",
                        vd["game"], seed_disp, vd["n_batches"], vd["window_used"],
                        window_top1,
                        if vd["top1_is_true_at_window"].as_bool().unwrap_or(false) { "是" } else { "否" },
                        vd["true_weight_at_window"].as_f64().unwrap_or(f64::NAN)
                    ));
                }
            }
        }
    }
    md
}

// ─────────────────────────────────────────────────────────────────────────────
// 测试（合成 JSONL，不跑真实产物——真实产物验收走 bin 复跑）
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    /// authored fixture 走 serde 路径（同时验证 skeleton.rs 反序列化形态可复用）。
    fn authored_fixture() -> Vec<AuthoredSkeleton> {
        let raw = r#"{
            "id": "authored_test",
            "name": "测试骨架",
            "provenance": "authored",
            "vocab_version": "test",
            "fingerprint": [3123, 3269, 3296, 3343, 3457, 3532],
            "steps": [
                {"goal": "setup_leader_trait", "member": {"family_id": 144, "form_id": 285}, "actions": []},
                {"goal": "setup_weather", "member": {"family_id": 144, "form_id": 285}, "actions": []}
            ]
        }"#;
        vec![serde_json::from_str(raw).expect("authored fixture 解析失败")]
    }

    fn jsonl_fixture() -> String {
        // 两局：turn1 道具（过滤）+ skill A8；turn2 switch A9；turn3 skill A1。
        // JSONL 契约 = 一行一条 JSON，禁止真实换行混入记录内。
        let mk = |game: u32| {
            let g = game.to_string();
            let mut s = String::new();
            s.push_str(r#"{"type":"teams","game":"#);
            s.push_str(&g);
            s.push_str(r#","seed":1,"sides":[{"side":0,"slots":[{"slot":0,"name":"雪影娃娃","family_id":144,"form_id":285,"game_base_conf_id":3123,"instance_id":1},{"slot":1,"name":"a","family_id":46,"form_id":132,"game_base_conf_id":3269,"instance_id":2},{"slot":2,"name":"b","family_id":392,"form_id":612,"game_base_conf_id":3296,"instance_id":3},{"slot":3,"name":"c","family_id":322,"form_id":539,"game_base_conf_id":3343,"instance_id":4},{"slot":4,"name":"d","family_id":141,"form_id":571,"game_base_conf_id":3457,"instance_id":5},{"slot":5,"name":"e","family_id":117,"form_id":466,"game_base_conf_id":3532,"instance_id":6}]},{"side":1,"slots":[]}]}"#);
            s.push('\n');
            s.push_str(r#"{"type":"turns","turn_rows":[{"turn":1,"actions":[{"side":0,"kind":"resonance_item","bucket":"A10","legal_available":null},{"side":1,"kind":"skill","bucket":"A1","legal_available":null}]},{"turn":2,"actions":[{"side":0,"kind":"skill","bucket":"A8","legal_available":["A1","A8","A9","A10"]},{"side":1,"kind":"skill","bucket":"A1","legal_available":null}]},{"turn":3,"actions":[{"side":0,"kind":"switch","bucket":"A9","legal_available":null}]}]}"#);
            s.push('\n');
            s.push_str(r#"{"type":"result","annotation":{}}"#);
            s.push('\n');
            s
        };
        format!("{}{}", mk(0), mk(1))
    }

    #[test]
    fn eval_arm_filters_resonance_and_produces_verdicts() {
        // 公开树 stub（assets/ 不随公开仓）下词表为空 ⇒ authored 无法投影、零种子；
        // 本测依赖真实词表投影，显式跳过（私有树恒 full）。
        if !battle_ai::perception::intent::skeleton::assets_available() {
            eprintln!("[stub-assets] 公开树无剧本域内嵌资产——本测依赖真实词表，显式跳过");
            return;
        }
        let out = eval_arm("skeleton", &jsonl_fixture(), &authored_fixture(), "测试骨架", 3, 2, 0.95, 8)
            .expect("评估应成功");
        assert_eq!(out.games, 2);
        assert_eq!(out.verdicts.len(), 2);
        // 每局 3 回合 1 批 → 短局（窗口缩到 1）。
        assert_eq!(out.short_window_games, 2);
        assert_eq!(out.verdicts[0].n_batches, 1);
        assert_eq!(out.verdicts[0].window_used, 1);
        // 道具行被过滤（skipped/缺桶不在此 fixture）。
        assert!(out.verdicts[0].true_weight_at_window.is_finite());
        // authored 骨架应已注入（真骨架权重 > 0）。
        assert!(out.verdicts[0].true_weight_at_window > 0.0);
    }

    #[test]
    fn fingerprint_incomplete_is_skipped_explicitly() {
        let mut j = jsonl_fixture();
        j = j.replace("\"game_base_conf_id\":3532", "\"game_base_conf_id\":null");
        let out = eval_arm("rule", &j, &authored_fixture(), "测试骨架", 3, 2, 0.95, 8)
            .expect("评估应成功");
        assert_eq!(out.games, 0);
        assert_eq!(out.skipped_fingerprint_incomplete, 2);
    }

    #[test]
    fn bucket_codes_roundtrip() {
        assert_eq!(bucket_from_code("A1"), Some(ActionBucket::HighDamage));
        assert_eq!(bucket_from_code("A8"), Some(ActionBucket::Weather));
        assert_eq!(bucket_from_code("A11"), Some(ActionBucket::Refill));
        assert_eq!(bucket_from_code("A12"), None);
        assert_eq!(bucket_from_code("X"), None);
    }
}
