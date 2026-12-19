//! 对位/局面画像真实冻结集探针（ADR-505 MVP 验证，临时实验件）。
//!
//! 读取 `advisor_frozen/v1` 冻结集，重放前 N 个决策点，调用
//! `boundary_common::matchup_profile` 生成 `position_profile/v1` 与 `lineup_profile/v1`，
//! 输出逐决策摘要 + 完整画像 JSON（用于人工核对「为什么判优/劣」）。
//!
//! 口径：冻结源状态为全知状态（与 advisor_eval 一致）；本探针只验证画像计算与可解释性，
//! 不把输出当胜率，也不接产品链路。

use std::collections::HashMap;
use std::path::PathBuf;

use anyhow::{anyhow, bail, Context, Result};
use clap::Parser;
use serde_json::{json, Value};

use battle_ai::deep_advisor::legal_actions as project_legal_actions;
use battle_core::models::battle_state::BattleState;

use boundary_common::matchup_profile::{
    build_lineup_profile_default, build_position_profile_default, ExchangeVerdict, Initiative,
    LineupProfile, PositionProfile,
};
use self_play::advisor_eval::{replay_frozen_game, FrozenBundle, FrozenDecision};

#[derive(Debug, Parser)]
struct Args {
    /// `advisor_frozen/v1` JSON 路径。
    #[arg(long)]
    frozen: PathBuf,
    /// 最多评估前 N 个决策点（0 = 全部）。
    #[arg(long, default_value_t = 5)]
    limit: usize,
    /// 输出 JSON 路径。
    #[arg(long)]
    out: PathBuf,
}

#[derive(Debug, Clone)]
struct Selected {
    decision: FrozenDecision,
    state: BattleState,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let raw = std::fs::read_to_string(&args.frozen)
        .with_context(|| format!("读取冻结集失败: {}", args.frozen.display()))?;
    let bundle: FrozenBundle = serde_json::from_str(&raw)?;
    let mut selected = collect(&bundle)?;
    if args.limit > 0 && selected.len() > args.limit {
        selected.truncate(args.limit);
    }

    let mut rows: Vec<Value> = Vec::new();
    for sel in &selected {
        let d = &sel.decision;
        let pos = build_position_profile_default(&sel.state, d.side).ok_or_else(|| {
            anyhow!("决策点 {} 局面画像不可算（side={}）", d.id, d.side)
        })?;
        let lineup = build_lineup_profile_default(&sel.state, d.side).ok_or_else(|| {
            anyhow!("决策点 {} 阵容画像不可算（side={}）", d.id, d.side)
        })?;
        print_summary(&d.id, &d.kind, d.turn, d.side, &pos, &lineup);
        rows.push(json!({
            "id": d.id,
            "kind": d.kind,
            "turn": d.turn,
            "side": d.side,
            "position": pos,
            "lineup": lineup,
        }));
    }
    let out = json!({
        "schema": "profile_probe/v1",
        "frozen": args.frozen.to_string_lossy(),
        "evaluated": rows.len(),
        "rows": rows,
    });
    if let Some(parent) = args.out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&args.out, serde_json::to_string_pretty(&out)? + "\n")?;
    println!("[profile-probe] out={}", args.out.display());
    Ok(())
}

fn print_summary(id: &str, kind: &str, turn: i32, side: usize, pos: &PositionProfile, lineup: &LineupProfile) {
    let verdict_label = |v: ExchangeVerdict| match v {
        ExchangeVerdict::Favorable => "fav",
        ExchangeVerdict::Even => "even",
        ExchangeVerdict::Unfavorable => "unfav",
    };
    let init_label = |i: Initiative| match i {
        Initiative::MyThreat => "my_threat",
        Initiative::EnemyThreat => "enemy_threat",
        Initiative::MutualThreat => "mutual",
        Initiative::Neutral => "neutral",
    };
    let unanswered = lineup
        .enemy_answer_counts
        .iter()
        .filter(|c| c.answer_count == 0)
        .count();
    let active_desc = match pos.active.as_ref() {
        Some(a) => format!(
            "{}({}) vs {}({}) -> {}",
            a.my.name,
            a.my.types.join("+"),
            a.enemy.name,
            a.enemy.types.join("+"),
            verdict_label(a.verdict)
        ),
        None => "forced_switch(no_active)".to_string(),
    };
    println!(
        "[profile] {id} {kind} t{turn} side{side} | active={} | safe_sw={} bench_ans={} enemy_safe={} | init={} my_ko={} enemy_ko={} | lineup fav/even/unfav={}/{}/{} unanswered_enemy={} | switch_plans={}",
        active_desc,
        pos.retreat.safe_switch_in_count,
        pos.retreat.bench_answer_count,
        pos.retreat.enemy_safe_switch_in_count,
        init_label(pos.tempo.initiative),
        pos.tempo.my_threatens_ko,
        pos.tempo.enemy_threatens_ko,
        lineup.favorable_pairs,
        lineup.even_pairs,
        lineup.unfavorable_pairs,
        unanswered,
        pos.enemy_switch_plans.len(),
    );
}

fn collect(bundle: &FrozenBundle) -> Result<Vec<Selected>> {
    let mut by_game: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, d) in bundle.decisions.iter().enumerate() {
        by_game.entry(d.game_id.as_str()).or_default().push(i);
    }
    let mut slots: Vec<Option<Selected>> = (0..bundle.decisions.len()).map(|_| None).collect();
    for game in &bundle.source_games {
        let Some(indices) = by_game.get(game.game_id.as_str()) else {
            continue;
        };
        let mut wanted: HashMap<(usize, String, usize), usize> = HashMap::new();
        for &i in indices {
            let d = &bundle.decisions[i];
            wanted.insert((d.op_index, d.kind.clone(), d.side), i);
        }
        let mut matched = 0usize;
        let mut mismatch: Option<String> = None;
        replay_frozen_game(game, &bundle.global_pool, |visit| {
            let key = (visit.op_index, visit.kind.to_string(), visit.side);
            let Some(&idx) = wanted.get(&key) else {
                return Ok(());
            };
            let d = &bundle.decisions[idx];
            let cur_ids: Vec<String> = project_legal_actions(visit.state, visit.side)
                .into_iter()
                .map(|a| a.action_id)
                .collect();
            let stored: Vec<String> = d.legal_actions.iter().map(|a| a.action_id.clone()).collect();
            if cur_ids != stored {
                mismatch = Some(format!("决策点 {} 合法集与冻结记录不一致", d.id));
                return Err("legal_action_mismatch".into());
            }
            slots[idx] = Some(Selected {
                decision: d.clone(),
                state: visit.state.clone(),
            });
            matched += 1;
            Ok(())
        })
        .map_err(|e| {
            anyhow!(
                "重放 {} 失败: {}{}",
                game.game_id,
                e,
                mismatch.map(|m| format!("（{m}）")).unwrap_or_default()
            )
        })?;
        if matched != indices.len() {
            bail!(
                "{} 只匹配到 {matched}/{} 个选中决策点",
                game.game_id,
                indices.len()
            );
        }
    }
    let mut out = Vec::with_capacity(bundle.decisions.len());
    for (i, slot) in slots.into_iter().enumerate() {
        out.push(slot.ok_or_else(|| anyhow!("决策点 {} 未被重放匹配到", bundle.decisions[i].id))?);
    }
    Ok(out)
}
