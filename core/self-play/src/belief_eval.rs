//! 信念快照覆盖基线（ADR-487 D6 Batch A · 只读观测）。
//!
//! ## 当前实际实现效果（Batch A）
//! - 读取 ADR-486 冻结集（`advisor_frozen_v1.json`），逐决策点重建状态，按保守观测策略
//!   `opponent_active_only_conservative` 调用 `battle_ai::build_belief_snapshot`：
//!   己方全知（用户配置）+ 敌方仅当前出战槽位已揭示（物种 + 面板基础事实），
//!   技能/特性/形态未揭示，面板六维走 ADR-478 全未知合法区间；`TeamBelief` 无使用率先验
//!   来源故显式 `absent`；意图层输入缺省 `disabled`；`EnemyModel` 由冻结剧本里此前回合
//!   敌方动作类型重建（只读，用于 policy 块覆盖）。
//! - 产出覆盖/校准基线：快照确定性（双跑逐字节一致 / hash 校验）、已揭示/未知字段覆盖、
//!   面板区间**评估侧**覆盖率（用冻结状态真值对账，仅判定层读取，不进快照输入）。
//! - 不做：不改搜索/建议输出；不做多世界采样（Batch B）；不做 LLM 渲染（Batch C）；
//!   ECE/Brier 概率校准入 Batch B（当前无队伍/意图概率标签，显式登记）。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};

use battle_ai::enemy_model::EnemyModel;
use battle_ai::perception::belief::snapshot::{
    build_belief_snapshot, BeliefSnapshotInput, DecisionKind, ObservedVisibility, VersionAnchors,
};
use battle_core::models::battle_state::BattleState;

use crate::advisor_eval::{replay_frozen_game, FrozenBundle, FrozenDecision, FrozenGame, SCHEMA_FROZEN};
use crate::manifest;

/// 报告 schema（变更字段形态时升版本）。
pub const SCHEMA: &str = "belief_coverage/v1";
/// 生成器版本。
pub const GENERATOR_VERSION: &str = "belief-coverage-v1";
/// 保守观测策略名（写入报告，便于跨版本对账）。
pub const VISIBILITY_POLICY: &str = "opponent_active_only_conservative";

fn rate_json(hits: usize, total: usize) -> Value {
    json!({
        "hits": hits,
        "total": total,
        "rate": if total == 0 { Value::Null } else { json!(hits as f64 / total as f64) },
    })
}

#[derive(Default)]
struct Acc {
    total: usize,
    by_kind: BTreeMap<String, usize>,
    by_side: BTreeMap<String, usize>,
    hashes: BTreeSet<String>,
    duplicate_build_mismatches: usize,
    hash_valid: usize,
    own_pets_sum: usize,
    opp_revealed_slots_sum: usize,
    opp_slots_sum: usize,
    unrevealed_slots_sum: usize,
    active_policy_applicable: usize,
    active_species_revealed: usize,
    active_basics_visible: usize,
    unknown_dim_counts: BTreeMap<String, usize>,
    unknown_field_counts: BTreeMap<String, usize>,
    team_belief_status: BTreeMap<String, usize>,
    policy_status: BTreeMap<String, usize>,
    policy_observed_turns: Vec<f64>,
    intent_status: BTreeMap<String, usize>,
    degradation_counts: BTreeMap<String, usize>,
    revealed_slot_total: usize,
    slots_with_interval: usize,
    slots_base_stats_missing: usize,
    interval_slot_total: usize,
    interval_slot_all6_hits: usize,
    joint_inconsistent: usize,
    stat_cov_hits: BTreeMap<String, usize>,
    stat_cov_total: BTreeMap<String, usize>,
    stat_width_sum: BTreeMap<String, f64>,
    mismatch_samples: Vec<Value>,
}

impl Acc {
    fn record(
        &mut self,
        state: &BattleState,
        game: &FrozenGame,
        decision: &FrozenDecision,
        side: usize,
        anchors_engine_rev: &str,
        anchors_rules_hash: &str,
        anchors_db_hash: &str,
    ) -> std::result::Result<(), String> {
        let opp = 1usize.wrapping_sub(side);
        let mut vis = ObservedVisibility::default();
        let mut active_policy_applicable = false;
        if let Some(opp_state) = state.sides.get(opp) {
            if let Some(pet) = opp_state.pets.get(opp_state.current_idx) {
                if !pet.is_placeholder {
                    vis.enemy_revealed_slots.insert(opp_state.current_idx);
                    vis.enemy_active_basics_visible = true;
                    active_policy_applicable = true;
                }
            }
        }

        // 仅由冻结剧本中「此前回合」的敌方动作类型重建 EnemyModel（只读观测）。
        let mut enemy_model = EnemyModel::new();
        let limit = decision.op_index.min(game.ops.len());
        for op in &game.ops[..limit] {
            // 暂停恢复帧复用同一动作对：跳过，避免同一动作重复计入倾向统计。
            if op.resolutions.pending_switch.is_some()
                || op.resolutions.pending_evolution.is_some()
            {
                continue;
            }
            let Some(actions) = &op.actions else {
                continue;
            };
            let Some(action) = actions.get(opp) else {
                continue;
            };
            let kind = EnemyModel::kind_of(action);
            enemy_model.observe_kind(kind, format!("observed:{}", kind.name()));
        }

        let anchors = VersionAnchors {
            engine_rev: anchors_engine_rev.to_string(),
            rules_hash: anchors_rules_hash.to_string(),
            db_hash: anchors_db_hash.to_string(),
            prior_version: None,
            calibration_version: None,
        };
        let kind = DecisionKind::parse(&decision.kind)
            .ok_or_else(|| format!("未知决策类型: {}", decision.kind))?;
        let input = BeliefSnapshotInput {
            state,
            side,
            decision_kind: kind,
            revision: 0,
            anchors: &anchors,
            visibility: &vis,
            enemy_model: Some(&enemy_model),
            team_belief: None,
            intent: None,
        };
        let snapshot = build_belief_snapshot(&input);
        let snapshot_again = build_belief_snapshot(&input);

        self.total += 1;
        *self.by_kind.entry(decision.kind.clone()).or_insert(0) += 1;
        *self.by_side.entry(side.to_string()).or_insert(0) += 1;
        self.hashes.insert(snapshot.snapshot_hash.clone());
        if snapshot.canonical_json() != snapshot_again.canonical_json() {
            self.duplicate_build_mismatches += 1;
        }
        if snapshot.hash_is_valid() {
            self.hash_valid += 1;
        }

        self.own_pets_sum += snapshot.revealed.own_pets.len();
        self.opp_revealed_slots_sum += snapshot.revealed.opponent_pets.len();
        if active_policy_applicable {
            self.active_policy_applicable += 1;
        }
        if snapshot.revealed.opponent_pets.iter().any(|p| p.active) {
            self.active_species_revealed += 1;
        }
        if snapshot
            .revealed
            .opponent_pets
            .iter()
            .any(|p| p.active && p.hp.is_some())
        {
            self.active_basics_visible += 1;
        }

        for dim in &snapshot.uncertainty.unknown_dimensions {
            *self.unknown_dim_counts.entry(dim.clone()).or_insert(0) += 1;
        }
        self.opp_slots_sum += snapshot.static_hidden.opponent_slots.len();
        for slot in &snapshot.static_hidden.opponent_slots {
            if !slot.revealed {
                self.unrevealed_slots_sum += 1;
            }
            for uf in &slot.unknown_fields {
                *self
                    .unknown_field_counts
                    .entry(format!("{}.{}", uf.field, uf.reason))
                    .or_insert(0) += 1;
            }
            if slot.revealed {
                self.revealed_slot_total += 1;
                if slot.stat_interval.is_some() {
                    self.slots_with_interval += 1;
                } else if slot.stats_status == "base_stats_missing" {
                    self.slots_base_stats_missing += 1;
                }
            }
        }
        *self
            .team_belief_status
            .entry(snapshot.static_hidden.team_belief.status.clone())
            .or_insert(0) += 1;
        *self
            .policy_status
            .entry(snapshot.policy.status.clone())
            .or_insert(0) += 1;
        if snapshot.policy.status == "available" {
            self.policy_observed_turns
                .push(snapshot.policy.observed_turns as f64);
        }
        *self
            .intent_status
            .entry(snapshot.intent.status.clone())
            .or_insert(0) += 1;
        for d in &snapshot.degradations {
            *self.degradation_counts.entry(d.clone()).or_insert(0) += 1;
        }

        // 评估侧真值对账（仅判定层读取；快照输入未触碰未揭示隐藏字段）。
        if let Some(opp_state) = state.sides.get(opp) {
            for slot in &snapshot.static_hidden.opponent_slots {
                let Some(interval) = &slot.stat_interval else {
                    continue;
                };
                let Some(pet) = opp_state.pets.get(slot.slot) else {
                    continue;
                };
                let truth = pet.spec.stats;
                let checks: [(&str, i32, i32, i32); 6] = [
                    ("hp", truth.hp, interval.hp.min, interval.hp.max),
                    ("attack", truth.attack, interval.attack.min, interval.attack.max),
                    (
                        "magic_attack",
                        truth.magic_attack,
                        interval.magic_attack.min,
                        interval.magic_attack.max,
                    ),
                    ("defense", truth.defense, interval.defense.min, interval.defense.max),
                    (
                        "magic_defense",
                        truth.magic_defense,
                        interval.magic_defense.min,
                        interval.magic_defense.max,
                    ),
                    ("speed", truth.speed, interval.speed.min, interval.speed.max),
                ];
                let mut all6 = true;
                for (name, value, min, max) in checks {
                    let ok = value >= min && value <= max;
                    *self.stat_cov_total.entry(name.to_string()).or_insert(0) += 1;
                    if ok {
                        *self.stat_cov_hits.entry(name.to_string()).or_insert(0) += 1;
                    } else {
                        all6 = false;
                        if self.mismatch_samples.len() < 10 {
                            self.mismatch_samples.push(json!({
                                "decision_id": decision.id,
                                "slot": slot.slot,
                                "species": slot.species,
                                "field": name,
                                "truth": value,
                                "interval_min": min,
                                "interval_max": max,
                            }));
                        }
                    }
                    *self.stat_width_sum.entry(name.to_string()).or_insert(0.0) +=
                        (max - min) as f64;
                }
                self.interval_slot_total += 1;
                if all6 {
                    self.interval_slot_all6_hits += 1;
                }
                if !interval.joint_consistent {
                    self.joint_inconsistent += 1;
                }
            }
        }
        Ok(())
    }
}

fn mean_of(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        None
    } else {
        Some(values.iter().sum::<f64>() / values.len() as f64)
    }
}

/// 读取冻结集并产出覆盖基线（JSON + Markdown；纯计算不落盘）。
pub fn evaluate_frozen_belief(bundle: &FrozenBundle) -> Result<(Value, String)> {
    if bundle.schema != SCHEMA_FROZEN {
        bail!(
            "冻结集 schema 不匹配：期望 {SCHEMA_FROZEN}，实际 {}",
            bundle.schema
        );
    }
    let frozen_json = serde_json::to_string(bundle)? + "\n";
    let frozen_hash = format!("{:016x}", manifest::fnv1a64(frozen_json.as_bytes()));

    let mut by_game: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, d) in bundle.decisions.iter().enumerate() {
        by_game.entry(d.game_id.as_str()).or_default().push(i);
    }
    let mut acc = Acc::default();
    let mut matched_total = 0usize;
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
        replay_frozen_game(game, &bundle.global_pool, |visit| {
            let key = (visit.op_index, visit.kind.to_string(), visit.side);
            let Some(&idx) = wanted.get(&key) else {
                return Ok(());
            };
            let decision = &bundle.decisions[idx];
            acc.record(
                visit.state,
                game,
                decision,
                visit.side,
                &bundle.meta.engine_rev,
                &bundle.meta.rule_hash,
                &bundle.meta.db_hash,
            )?;
            matched += 1;
            Ok(())
        })
        .map_err(|e| anyhow::anyhow!("重放 {} 失败: {e}", game.game_id))?;
        if matched != indices.len() {
            bail!(
                "{} 只匹配到 {matched}/{} 个冻结决策点",
                game.game_id,
                indices.len()
            );
        }
        matched_total += matched;
    }
    if matched_total != bundle.decisions.len() {
        bail!(
            "冻结决策点未全部匹配：{matched_total}/{}",
            bundle.decisions.len()
        );
    }

    let total = acc.total;
    let revealed_slot_total = acc.revealed_slot_total;
    let stat_coverage: Value = {
        let mut per_stat = serde_json::Map::new();
        for name in [
            "hp",
            "attack",
            "magic_attack",
            "defense",
            "magic_defense",
            "speed",
        ] {
            let hits = acc.stat_cov_hits.get(name).copied().unwrap_or(0);
            let tot = acc.stat_cov_total.get(name).copied().unwrap_or(0);
            let mean_width = if tot == 0 {
                Value::Null
            } else {
                json!(
                    acc.stat_width_sum.get(name).copied().unwrap_or(0.0) / tot as f64
                )
            };
            per_stat.insert(
                name.to_string(),
                json!({
                    "coverage": rate_json(hits, tot),
                    "mean_width": mean_width,
                }),
            );
        }
        json!({
            "truth_source": "evaluation_only_frozen_state_panel_stats_not_in_snapshot_input",
            "revealed_slots_total": revealed_slot_total,
            "slots_with_interval": acc.slots_with_interval,
            "slots_base_stats_missing": acc.slots_base_stats_missing,
            "interval_coverage_of_revealed_slots": rate_json(acc.slots_with_interval, revealed_slot_total),
            "interval_slots_all6_covered": rate_json(acc.interval_slot_all6_hits, acc.interval_slot_total),
            "joint_inconsistent_interval_slots": rate_json(acc.joint_inconsistent, acc.interval_slot_total),
            "per_stat": Value::Object(per_stat),
            "out_of_range_samples": acc.mismatch_samples,
        })
    };

    let mut notes: Vec<String> = vec![
        "Batch A 只读观测：不改搜索/建议输出；尚未接入多世界采样、LLM 上下文渲染、训练样本字段。".to_string(),
        "观测策略 opponent_active_only_conservative：己方全知（用户配置）+ 敌方仅当前出战槽位已揭示（物种+面板基础事实）；技能/特性/形态/其余槽位未揭示；面板六维走 ADR-478 全未知合法区间。".to_string(),
        "冻结集 v1 不含使用率先验与意图层输入：TeamBelief 状态 absent、意图状态 disabled；因此 TeamBelief/意图概率校准（ECE/Brier）尚无标签，本轮只报覆盖基线（不伪造校准数字）。".to_string(),
        "EnemyModel 仅由冻结剧本中此前回合的敌方动作类型重建（只读）；identity 动作身份计数未重建，policy.top_action_identities 为空属预期；observed_turns=0 时 policy.status=no_evidence（附 degradation）。".to_string(),
        "冻结集不含同纪元修订号：基线快照 revision 固定 0（Batch B 与线上快照对账时须按真实 revision 区分）。".to_string(),
        "面板区间覆盖率以冻结状态真值为评估侧对账（仅判定层读取，不进快照输入；L1-020/observed 红线）。".to_string(),
    ];
    if acc.interval_slot_all6_hits < acc.interval_slot_total {
        notes.push(format!(
            "面板区间对账：{}/{} 个带区间已揭示槽存在维度越界（样本见 stats_interval.out_of_range_samples）；冻结集 v1 源对局 spec.stats 与 base_stats 同为种子库种族值（self-play 口径，非真实 PVP 培养面板），极低种族值可能低于全未知培养合法下限（如卡瓦重 magic_attack=14 < 15）——属输入前提差异，不静默改区间、不伪造覆盖。",
            acc.interval_slot_total - acc.interval_slot_all6_hits,
            acc.interval_slot_total
        ));
    }

    let report = json!({
        "schema": SCHEMA,
        "generator_version": GENERATOR_VERSION,
        "manifest": {
            "frozen_schema": bundle.schema,
            "frozen_hash": frozen_hash,
            "frozen_generator_version": bundle.generator_version,
            "seed": bundle.meta.seed,
            "games": bundle.source_games.len(),
            "decisions": bundle.decisions.len(),
            "engine_rev": bundle.meta.engine_rev,
            "generator_code_rev": manifest::git_rev(),
            "engine_source_hash": bundle.meta.engine_source_hash,
            "rule_hash": bundle.meta.rule_hash,
            "db_hash": bundle.meta.db_hash,
            "visibility_policy": VISIBILITY_POLICY,
        },
        "summary": {
            "decisions": total,
            "by_kind": acc.by_kind,
            "by_side": acc.by_side,
            "unique_snapshot_hashes": acc.hashes.len(),
            "hash_valid_snapshots": rate_json(acc.hash_valid, total),
            "duplicate_build_mismatches": acc.duplicate_build_mismatches,
        },
        "revealed": {
            "own_pets_mean": if total == 0 { Value::Null } else { json!(acc.own_pets_sum as f64 / total as f64) },
            "opponent_revealed_slots_mean": if total == 0 { Value::Null } else { json!(acc.opp_revealed_slots_sum as f64 / total as f64) },
            "active_policy_applicable": rate_json(acc.active_policy_applicable, total),
            "active_species_revealed": rate_json(acc.active_species_revealed, total),
            "active_basics_visible": rate_json(acc.active_basics_visible, total),
        },
        "hidden": {
            "opponent_slots_mean": if total == 0 { Value::Null } else { json!(acc.opp_slots_sum as f64 / total as f64) },
            "unrevealed_slots_mean": if total == 0 { Value::Null } else { json!(acc.unrevealed_slots_sum as f64 / total as f64) },
            "unknown_dimension_counts": acc.unknown_dim_counts,
            "unknown_field_counts": acc.unknown_field_counts,
            "team_belief_status_counts": acc.team_belief_status,
            "intent_status_counts": acc.intent_status,
            "degradation_counts": acc.degradation_counts,
        },
        "policy": {
            "status_counts": acc.policy_status,
            "observed_turns_mean": mean_of(&acc.policy_observed_turns),
        },
        "stats_interval": stat_coverage,
        "notes": notes,
    });

    let markdown = render_markdown(&report);
    Ok((report, markdown))
}

fn pct(v: &Value) -> String {
    match v.get("rate").and_then(|r| r.as_f64()) {
        Some(rate) => {
            let hits = v.get("hits").and_then(|h| h.as_u64()).unwrap_or(0);
            let total = v.get("total").and_then(|t| t.as_u64()).unwrap_or(0);
            format!("{:.4}（{}/{}）", rate, hits, total)
        }
        None => "—（0/0）".to_string(),
    }
}

fn render_markdown(report: &Value) -> String {
    let mut s = String::new();
    s.push_str("# AI 军师信念快照覆盖基线（ADR-487 Batch A · belief_snapshot/v1）\n\n");
    let m = &report["manifest"];
    s.push_str(&format!(
        "- schema: `{}` · generator: `{}`\n",
        report["schema"].as_str().unwrap_or(""),
        report["generator_version"].as_str().unwrap_or("")
    ));
    s.push_str(&format!(
        "- frozen: `{}`（`{}`）· seed {} · {} 局 / {} 决策点\n",
        m["frozen_hash"].as_str().unwrap_or(""),
        m["frozen_schema"].as_str().unwrap_or(""),
        m["seed"].as_u64().unwrap_or(0),
        m["games"].as_u64().unwrap_or(0),
        m["decisions"].as_u64().unwrap_or(0)
    ));
    s.push_str(&format!(
        "- engine_rev: `{}` · rule_hash: `{}` · db_hash: `{}` · visibility_policy: `{}`\n\n",
        m["engine_rev"].as_str().unwrap_or(""),
        m["rule_hash"].as_str().unwrap_or(""),
        m["db_hash"].as_str().unwrap_or(""),
        m["visibility_policy"].as_str().unwrap_or("")
    ));

    s.push_str("## 快照确定性与覆盖概况\n\n| 指标 | 值 |\n|---|---|\n");
    let sum = &report["summary"];
    s.push_str(&format!(
        "| 决策点 | {} |\n",
        sum["decisions"].as_u64().unwrap_or(0)
    ));
    s.push_str(&format!(
        "| 唯一 snapshot_hash | {} |\n",
        sum["unique_snapshot_hashes"].as_u64().unwrap_or(0)
    ));
    s.push_str(&format!(
        "| hash 合法快照 | {} |\n",
        pct(&sum["hash_valid_snapshots"])
    ));
    s.push_str(&format!(
        "| 双构建不一致 | {} |\n",
        sum["duplicate_build_mismatches"].as_u64().unwrap_or(0)
    ));
    s.push_str(&format!(
        "| 己方已揭示宠均数 | {} |\n",
        fmt_num(&report["revealed"]["own_pets_mean"])
    ));
    s.push_str(&format!(
        "| 敌方已揭示槽均数 | {} |\n",
        fmt_num(&report["revealed"]["opponent_revealed_slots_mean"])
    ));
    s.push_str(&format!(
        "| 敌方出战物种已揭示 | {} |\n",
        pct(&report["revealed"]["active_species_revealed"])
    ));
    s.push_str(&format!(
        "| 敌方出战基础事实可见 | {} |\n",
        pct(&report["revealed"]["active_basics_visible"])
    ));
    s.push_str(&format!(
        "| 敌方未揭示槽均数 | {} |\n\n",
        fmt_num(&report["hidden"]["unrevealed_slots_mean"])
    ));

    s.push_str("## 未知维度 / 字段频次\n\n| 键 | 次数 |\n|---|---|\n");
    if let Some(map) = report["hidden"]["unknown_dimension_counts"].as_object() {
        for (k, v) in map {
            s.push_str(&format!("| `{k}` | {} |\n", v.as_u64().unwrap_or(0)));
        }
    }
    if let Some(map) = report["hidden"]["unknown_field_counts"].as_object() {
        for (k, v) in map {
            s.push_str(&format!("| field `{k}` | {} |\n", v.as_u64().unwrap_or(0)));
        }
    }

    s.push_str("\n## 面板区间覆盖（评估侧真值对账，仅判定用）\n\n");
    let st = &report["stats_interval"];
    s.push_str(&format!(
        "- 已揭示槽位: {} · 带区间: {} · base_stats 缺失: {} · 区间覆盖: {}\n\n",
        st["revealed_slots_total"].as_u64().unwrap_or(0),
        st["slots_with_interval"].as_u64().unwrap_or(0),
        st["slots_base_stats_missing"].as_u64().unwrap_or(0),
        pct(&st["interval_coverage_of_revealed_slots"])
    ));
    s.push_str(&format!(
        "- 六维全在区间内: {} · 保守外包（joint_consistent=false）: {}\n\n",
        pct(&st["interval_slots_all6_covered"]),
        pct(&st["joint_inconsistent_interval_slots"])
    ));
    s.push_str("| 属性 | 真值覆盖率 | 平均区间宽度 |\n|---|---|---|\n");
    if let Some(per) = st["per_stat"].as_object() {
        for (name, v) in per {
            s.push_str(&format!(
                "| `{name}` | {} | {} |\n",
                pct(&v["coverage"]),
                fmt_num(&v["mean_width"])
            ));
        }
    }

    s.push_str("\n## 块状态分布\n\n");
    s.push_str(&format!(
        "- TeamBelief: `{}` · 意图: `{}` · Policy: `{}` · observed_turns 均值: {}\n",
        report["hidden"]["team_belief_status_counts"],
        report["hidden"]["intent_status_counts"],
        report["policy"]["status_counts"],
        fmt_num(&report["policy"]["observed_turns_mean"])
    ));
    if let Some(map) = report["hidden"]["degradation_counts"].as_object() {
        s.push_str("\n降级/缺失登记：\n\n");
        for (k, v) in map {
            s.push_str(&format!("- `{k}` ×{}\n", v.as_u64().unwrap_or(0)));
        }
    }

    if let Some(notes) = report["notes"].as_array() {
        s.push_str("\n## 口径与降级\n\n");
        for n in notes {
            if let Some(text) = n.as_str() {
                s.push_str(&format!("- {text}\n"));
            }
        }
    }

    s.push_str("\n## 复现命令（仓库根；私有数据环境）\n\n```bash\n");
    s.push_str(
        "cargo run --manifest-path core/Cargo.toml --release -p self-play --bin belief_eval -- \\\n  --frozen docs/evals/advisor/advisor_frozen_v1.json --out docs/evals/advisor\n",
    );
    s.push_str("```\n\n> 同参数加 `--selftest` 可验双跑逐字节一致。\n");
    s
}

fn fmt_num(v: &Value) -> String {
    match v.as_f64() {
        Some(x) => format!("{x:.4}"),
        None => "—".to_string(),
    }
}

/// 写报告文件（JSON + Markdown），文件名带 seed。
pub fn write_outputs(
    out_dir: &std::path::Path,
    seed: u32,
    report: &Value,
    markdown: &str,
) -> Result<(std::path::PathBuf, std::path::PathBuf)> {
    std::fs::create_dir_all(out_dir)
        .with_context(|| format!("创建输出目录失败: {}", out_dir.display()))?;
    let json_path = out_dir.join(format!("belief_coverage_seed{seed}.json"));
    let md_path = out_dir.join(format!("belief_coverage_seed{seed}.md"));
    std::fs::write(&json_path, serde_json::to_string_pretty(report)? + "\n")?;
    std::fs::write(&md_path, markdown)?;
    Ok((json_path, md_path))
}

/// 同输入双跑逐字节一致（JSON + Markdown）。
pub fn self_test(bundle: &FrozenBundle) -> Result<()> {
    let (r1, m1) = evaluate_frozen_belief(bundle)?;
    let (r2, m2) = evaluate_frozen_belief(bundle)?;
    if serde_json::to_string(&r1)? != serde_json::to_string(&r2)? || m1 != m2 {
        bail!("belief_eval selftest 失败：同输入双跑不一致");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::advisor_eval::build_frozen_bundle;
    use crate::ai_bench::{AgentDef, PetDef, PoolConfig, TeamDef};
    use crate::db::test_support::write_test_db;

    fn test_pool() -> PoolConfig {
        let mk_pet = |name: &str, skill: &str| PetDef {
            name: name.into(),
            form_uid: None,
            form_name: None,
            trait_name: None,
            skills: vec![skill.into(), "撞击".into()],
            leader_forms: vec![],
            leader_trait_name: None,
            nature_name: None,
            ivs: None,
        };
        let team = TeamDef {
            id: "test_team".into(),
            label: Some("测试队".into()),
            source: Some("hand".into()),
            note: None,
            resonance_magic: None,
            script_skeleton: None,
            pets: vec![
                mk_pet("草苗", "飞叶快刀"),
                mk_pet("水苗", "水枪"),
                mk_pet("火苗", "火花"),
            ],
        };
        let mk_agent = |id: &str| AgentDef {
            id: id.into(),
            kind: "rule_based".into(),
            label: None,
            tier: None,
            epsilon: None,
            iterations: None,
            of: None,
            team: None,
            template: None,
            variant: None,
            script_turns: None,
            batch_len: None,
            rollout_turns: None,
            world_policy: None,
            category: None,
            model: None,
            skeleton: None,
            rollout_policy: None,
            frontier_heuristics: None,
            belief_k: None,
            belief_visibility: None,
            nash_rollouts_per_cell: None,
            bounded_budget: None,
            bounded_kappa: None,
            bounded_min_samples: None,
            bounded_margin: None,
            bounded_state_conditional: None,
        };
        PoolConfig {
            version: 1,
            name: Some("belief-eval-test".into()),
            db: None,
            notes: vec![],
            corpus: None,
            teams: vec![team],
            self_agents: vec![mk_agent("self_rule")],
            opponents: vec![mk_agent("rule_based")],
            bench_teams: vec!["test_team".into()],
            rollout_turns: Some(5),
            hidden_world: None,
        }
    }

    #[test]
    fn belief_coverage_report_is_deterministic_and_has_denominators() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("seed.sqlite");
        write_test_db(&db_path);
        let db = crate::db::Db::open(&db_path).unwrap();
        let pool = test_pool();
        let bytes = serde_json::to_vec(&pool).unwrap();
        let bundle = build_frozen_bundle(&pool, &bytes, &db, &db_path, 1, 3, 42, None, None).unwrap();
        let (r1, m1) = evaluate_frozen_belief(&bundle).unwrap();
        let (r2, m2) = evaluate_frozen_belief(&bundle).unwrap();
        assert_eq!(r1, r2);
        assert_eq!(m1, m2);
        assert_eq!(r1["schema"], SCHEMA);
        assert_eq!(r1["summary"]["decisions"].as_u64().unwrap() as usize, bundle.decisions.len());
        assert_eq!(r1["summary"]["duplicate_build_mismatches"].as_u64(), Some(0));
        assert_eq!(
            r1["summary"]["hash_valid_snapshots"]["total"].as_u64().unwrap() as usize,
            bundle.decisions.len()
        );
        assert_eq!(r1["revealed"]["active_species_revealed"]["total"].as_u64().unwrap() as usize, bundle.decisions.len());
        let total_stats = r1["stats_interval"]["revealed_slots_total"].as_u64().unwrap();
        assert!(total_stats > 0, "至少应有已揭示敌方槽位用于区间覆盖");
        assert_eq!(
            r1["stats_interval"]["interval_coverage_of_revealed_slots"]["total"]
                .as_u64()
                .unwrap(),
            total_stats
        );
        assert!(m1.contains("信念快照覆盖基线"));
    }
}
