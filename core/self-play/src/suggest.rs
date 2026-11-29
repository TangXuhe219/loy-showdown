//! M3 阶段二编排（ADR-060 v1.3 · AD-6）：反制候选的引擎验证回路。
//!
//! 流程：基线压力测试 → M2 归因定位**受害槽**（对应「影狸→黑羽夫人」语义）→
//! `team-advisor::suggest_counter_pick` 阶段一四维打分 → Top-K 候选**威胁感知配装**
//! （每克制威胁的属性取最高威力技 + 余位补最强——古卷执政官取「天光」而非纯威力序）→
//! 替换受害槽同池重跑 → Δ 胜率 → `suggestion_report.json`（契约 §4.5）。
//!
//! 阶段一 = team-advisor 纯函数（wasm 可复用）；本模块 = 工具层编排（DB 装配 + 引擎跑批）。

use std::collections::HashMap;
use std::path::Path;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

use crate::db::{Db, FormRow, GameData, SkillRow};
use crate::sampler::SourcedSide;
use crate::stress::{self, StressConfig, StressInputs};
use damage_core::element_type::ElementType;
use damage_core::type_chart::full_type_chart;
use team_advisor::suggest_counter_pick;
use team_advisor::{CounterCandidateInput, CounterPickInput, MemberInput, OffenderInput};

// ───────────────────────────────────────────────────────────────
// 威胁清单文件契约（ADR-060 §4.4）
// ───────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct OffendersFile {
    pub version: u32,
    /// 口径戳：`curated`（V0）/ `usage`（V1）/ `usage_x_winrate`（V2）。
    pub source: String,
    #[serde(default)]
    pub provenance: String,
    pub offenders: Vec<OffenderEntry>,
}

#[derive(Debug, Deserialize)]
pub struct OffenderEntry {
    pub pet_name: String,
    #[serde(default = "default_weight")]
    pub threat_weight: f64,
    #[serde(default)]
    pub note: Option<String>,
}

fn default_weight() -> f64 {
    1.0
}

// ───────────────────────────────────────────────────────────────
// 建议报告契约（ADR-060 §4.5）
// ───────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct SuggestionReport {
    pub version: u32,
    pub meta: SuggestMeta,
    pub base: SuggestBase,
    pub candidates: Vec<SuggestedCandidate>,
    pub unverified_note: String,
}

#[derive(Debug, Serialize)]
pub struct SuggestMeta {
    pub engine_rev: String,
    pub db_hash: String,
    pub stress_a_hash: String,
    pub pool_hash: String,
    pub offenders_source: String,
    pub offenders_provenance: String,
    pub games_per_opponent: usize,
    pub seed: u32,
    pub approximation_flags: Vec<String>,
    /// ADR-059 训练回流分道（同 StressMeta.training_tier 口径：gold/silver）。
    pub training_tier: String,
}

#[derive(Debug, Serialize)]
pub struct SuggestBase {
    /// 基线全池平均胜率。
    pub pool_avg_win_rate: f64,
    /// 受害槽（M2 归因 primary_target 反查；无败局时 None → 候选不替换仅列榜）。
    pub victim_slot: Option<usize>,
    pub victim_pet: Option<String>,
    pub nemesis_label: Option<String>,
    pub top_loss_reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SuggestedCandidate {
    pub pet_name: String,
    /// 家族标识（CLI 装配口径 = pokedex_no）。
    pub family_id: i64,
    pub score: f64,
    pub offensive: f64,
    pub defensive: f64,
    pub stat_side: f64,
    pub coverage: f64,
    pub reasons: Vec<String>,
    pub beats: Vec<String>,
    /// 配置建议（威胁感知选择的技能名，≤4）。
    pub skills: Vec<String>,
    /// 阶段二引擎实测 Δ 胜率（Top-K 且有受害槽才有）。
    pub delta_win_rate: Option<f64>,
    pub verified: bool,
}

// ───────────────────────────────────────────────────────────────
// 装配辅助
// ───────────────────────────────────────────────────────────────

fn parse_type(name: &str) -> Option<ElementType> {
    ElementType::from_name(name.trim().to_lowercase().as_str())
}

fn form_defensive_types(form: &FormRow) -> Vec<String> {
    let mut t = Vec::new();
    if let Some(p) = &form.primary_type {
        t.push(p.clone());
    }
    if let Some(s) = &form.secondary_type {
        t.push(s.clone());
    }
    t
}

/// 学习面攻击技（威力>0 物理魔法系，威力降序确定性）。
fn attack_skills(data: &GameData, form_uid: &str) -> Vec<SkillRow> {
    let mut atk: Vec<SkillRow> = data
        .skills_all_by_form
        .get(form_uid)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|s| {
            s.power_value.unwrap_or(0) > 0
                && matches!(s.category.as_deref(), Some("physical") | Some("magical"))
        })
        .collect();
    atk.sort_by(|a, b| {
        b.power_value
            .unwrap_or(0)
            .cmp(&a.power_value.unwrap_or(0))
            .then(a.name.cmp(&b.name))
    });
    atk
}

/// 威胁精灵 → 阶段一输入（DB 装配：防守属性 + 实际攻击面〔top-8 攻击技属性去重〕+ 六维）。
pub fn build_offender_input(db: &Db, data: &GameData, entry: &OffenderEntry) -> Result<OffenderInput> {
    let form = db
        .form_by_name(&entry.pet_name)?
        .with_context(|| format!("威胁清单精灵不在种子库: {}", entry.pet_name))?;
    let atk = attack_skills(data, &form.form_uid);
    let mut attack_types: Vec<String> = Vec::new();
    for s in atk.iter().take(8) {
        if let Some(t) = &s.type_name {
            if !attack_types.contains(t) {
                attack_types.push(t.clone());
            }
        }
    }
    if attack_types.is_empty() {
        // 学习面无攻击技（极端）：退回主属性作攻击面
        attack_types = vec![form.primary_type.clone().unwrap_or_else(|| "normal".into())];
    }
    Ok(OffenderInput {
        family_id: form.pokedex_no,
        pet_name: form.pet_name.clone(),
        defensive_types: form_defensive_types(&form),
        attack_types,
        magic_defense: form.magic_defense,
        defense: form.defense,
        threat_weight: entry.threat_weight,
    })
}

/// 全库候选装配（排除我方已上阵图鉴；family_id = pokedex_no）。
fn build_candidates(data: &GameData, my_pokedex: &[i64]) -> Vec<CounterCandidateInput> {
    let mut out = Vec::with_capacity(data.candidates.len());
    for form in &data.candidates {
        if my_pokedex.contains(&form.pokedex_no) {
            continue;
        }
        let atk = attack_skills(data, &form.form_uid);
        if atk.is_empty() {
            continue;
        }
        let mut all_types: Vec<String> = Vec::new();
        let mut mag_types: Vec<String> = Vec::new();
        let mut phys_types: Vec<String> = Vec::new();
        for s in atk.iter().take(8) {
            let Some(t) = &s.type_name else { continue };
            if !all_types.contains(t) {
                all_types.push(t.clone());
            }
            match s.category.as_deref() {
                Some("magical") if !mag_types.contains(t) => mag_types.push(t.clone()),
                Some("physical") if !phys_types.contains(t) => phys_types.push(t.clone()),
                _ => {}
            }
        }
        out.push(CounterCandidateInput {
            family_id: form.pokedex_no,
            pet_name: form.pet_name.clone(),
            attack_skill_types: all_types,
            magical_attack_types: mag_types,
            physical_attack_types: phys_types,
            defensive_types: form_defensive_types(form),
            magic_attack: form.magic_attack,
            attack: form.attack,
        });
    }
    out
}

/// 威胁感知配装：先取「2x 克制任一威胁防守面」的属性各一最高威力技（魔攻窗口
/// 优先魔法系），余位按纯威力补足（≤4）——例：古卷执政官取「天光/虹光冲击」
/// 而非纯威力序的「彗星」。
pub fn threat_aware_skills(
    atk: &[SkillRow],
    offender_defs: &[Vec<ElementType>],
    magic_window: bool,
) -> Vec<String> {
    let chart = full_type_chart();
    let mut chosen: Vec<String> = Vec::new();
    let mut used_types: Vec<String> = Vec::new();
    let beats = |s: &SkillRow| -> bool {
        s.type_name
            .as_deref()
            .and_then(parse_type)
            .map(|a| offender_defs.iter().any(|d| chart.multiplier_against(a, d) >= 2.0))
            .unwrap_or(false)
    };
    // ① 克制威胁的属性各取一（魔攻窗口优先魔法系高威力）
    let mut beating: Vec<&SkillRow> = atk.iter().filter(|s| beats(s)).collect();
    beating.sort_by(|a, b| {
        let am = a.category.as_deref() == Some("magical");
        let bm = b.category.as_deref() == Some("magical");
        // 魔攻窗口：魔法系排前（(!magical) 升序 = true→false）
        let mag_rank = |m: bool| !m as u8;
        (if magic_window {
            mag_rank(bm).cmp(&mag_rank(am))
        } else {
            std::cmp::Ordering::Equal
        })
        .then(
            b.power_value
                .unwrap_or(0)
                .cmp(&a.power_value.unwrap_or(0)),
        )
        .then(a.name.cmp(&b.name))
    });
    for s in beating {
        if chosen.len() >= 4 {
            break;
        }
        if let Some(t) = &s.type_name {
            if used_types.contains(t) {
                continue;
            }
            used_types.push(t.clone());
            chosen.push(s.name.clone());
        }
    }
    // ② 余位按纯威力补足（属性同样去重——四技能位不浪费在同属性重复上）
    for s in atk {
        if chosen.len() >= 4 {
            break;
        }
        if chosen.contains(&s.name) {
            continue;
        }
        if let Some(t) = &s.type_name {
            if used_types.contains(t) {
                continue;
            }
            used_types.push(t.clone());
        }
        chosen.push(s.name.clone());
    }
    chosen
}

// ───────────────────────────────────────────────────────────────
// 主编排
// ───────────────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
pub fn run_suggest(
    my_team: &SourcedSide,
    pool: &[SourcedSide],
    db: &Db,
    data: &GameData,
    offenders_file: &OffendersFile,
    plan: &crate::runner::GatePlan,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
    games_per_opponent: usize,
    seed: u32,
    threads: usize,
    top_k: usize,
    inputs: &StressInputs,
    report_path: &Path,
) -> Result<SuggestionReport> {
    let chart = full_type_chart();
    let db_hash = stress_report_hash(&inputs.db_path);
    let _ = chart; // 保留克制表引用（后续端窗口/极端排除扩展），当前窗口判定在下方

    // ① 威胁清单 → 阶段一输入
    let offenders: Vec<OffenderInput> = offenders_file
        .offenders
        .iter()
        .map(|e| build_offender_input(db, data, e))
        .collect::<Result<_>>()?;
    if offenders.is_empty() {
        bail!("威胁清单为空——suggest 模式需要至少一只热门威胁精灵");
    }
    let offender_defs: Vec<Vec<ElementType>> = offenders
        .iter()
        .map(|o| o.defensive_types.iter().filter_map(|n| parse_type(n)).collect())
        .collect();
    let avg_mdef = offenders.iter().map(|o| o.magic_defense as f64).sum::<f64>() / offenders.len() as f64;
    let avg_def = offenders.iter().map(|o| o.defense as f64).sum::<f64>() / offenders.len() as f64;
    let span = avg_mdef.max(avg_def).max(1.0);
    let magic_window = (avg_def - avg_mdef) / span > 0.05;

    // ② 基线压力测试 + 受害槽定位（M2 归因）
    let cfg = StressConfig { games_per_opponent, seed, threads, top_n: 5, dump_logs: None };
    let base = stress::run_stress(my_team, pool, data, plan, provider.clone(), &cfg, inputs);
    let base_avg = base.summary.avg_win_rate;
    let worst = base
        .per_opponent
        .iter()
        .filter(|o| o.wins + o.losses > 0)
        .min_by(|a, b| {
            a.win_rate
                .partial_cmp(&b.win_rate)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.opponent_index.cmp(&b.opponent_index))
        });
    let top_loss = worst.and_then(|o| o.loss_attribution.first().cloned());
    let (victim_slot, victim_pet) = match &top_loss {
        Some(loss) => {
            let slot = my_team.side.pets.iter().position(|p| p.name == loss.primary_target);
            (slot, Some(loss.primary_target.clone()))
        }
        None => (None, None),
    };

    // ③ 阶段一：全库候选四维打分
    let pokedex_by_uid: HashMap<&str, i64> = data
        .candidates
        .iter()
        .map(|f| (f.form_uid.as_str(), f.pokedex_no))
        .collect();
    let my_pokedex: Vec<i64> = my_team
        .side
        .pets
        .iter()
        .filter_map(|p| p.form_uid.as_deref().and_then(|u| pokedex_by_uid.get(u).copied()))
        .collect();
    let members: Vec<MemberInput> = my_team
        .side
        .pets
        .iter()
        .map(|p| MemberInput {
            defensive_types: p.types.clone(),
            attack_skill_types: p.skills.iter().map(|s| s.type_.clone()).collect(),
        })
        .collect();
    let stage1 = suggest_counter_pick(&CounterPickInput {
        members,
        offenders,
        candidates: build_candidates(data, &my_pokedex),
        exclude_family_ids: Vec::new(),
        top_n: top_k,
        offenders_source: offenders_file.source.clone(),
    });

    // ④ 阶段二：Top-K 威胁感知配装 → 替换受害槽 → 同池重跑 → Δ 胜率
    let mut candidates: Vec<SuggestedCandidate> = Vec::new();
    for op in &stage1.candidates {        let form = data
            .candidates
            .iter()
            .find(|f| f.pokedex_no == op.family_id)
            .cloned();
        let (skills, delta) = match (&form, victim_slot) {
            (Some(f), Some(slot)) => {
                let atk = attack_skills(data, &f.form_uid);
                let names = threat_aware_skills(&atk, &offender_defs, magic_window);
                let snap_skills: Vec<_> = atk
                    .iter()
                    .filter(|s| names.contains(&s.name))
                    .map(|s| crate::convert::skill_row_to_snap(s))
                    .collect();
                let family = data
                    .family_by_pokedex
                    .get(&f.pokedex_no)
                    .cloned()
                    .unwrap_or_default();
                let pet = crate::convert::form_to_snap_pet(f, snap_skills, &family);
                let mut team = my_team.clone();
                team.side.pets[slot] = pet;
                team.slot_pools[slot] = team
                    .side
                    .pets[slot]
                    .skills
                    .iter()
                    .map(|s| crate::convert::snap_skill_to_spec(s))
                    .collect();
                let report =
                    stress::run_stress(&team, pool, data, plan, provider.clone(), &cfg, inputs);
                (names, Some(report.summary.avg_win_rate - base_avg))
            }
            _ => {
                // 无受害槽（基线无败局）→ 仅列榜不验证
                let names = form
                    .as_ref()
                    .map(|f| {
                        let atk = attack_skills(data, &f.form_uid);
                        threat_aware_skills(&atk, &offender_defs, magic_window)
                    })
                    .unwrap_or_default();
                (names, None)
            }
        };
        candidates.push(SuggestedCandidate {
            pet_name: op.pet_name.clone(),
            family_id: op.family_id,
            score: op.score,
            offensive: op.offensive,
            defensive: op.defensive,
            stat_side: op.stat_side,
            coverage: op.coverage,
            reasons: op.reasons.clone(),
            beats: op.beats.clone(),
            skills,
            delta_win_rate: delta,
            verified: delta.is_some(),
        });
    }
    let mut approximation_flags = base.meta.approximation_flags.clone();
    approximation_flags.push(format!("offenders_{}", offenders_file.source));
    approximation_flags.sort();
    approximation_flags.dedup();

    let report = SuggestionReport {
        version: 1,
        meta: SuggestMeta {
            engine_rev: crate::manifest::git_rev(),
            db_hash,
            stress_a_hash: stress_report_hash(&inputs.stress_a_path),
            pool_hash: stress_report_hash(&inputs.pool_path),
            offenders_source: offenders_file.source.clone(),
            offenders_provenance: offenders_file.provenance.clone(),
            games_per_opponent,
            seed,
            training_tier: if approximation_flags.is_empty() { "gold".into() } else { "silver".into() },
            approximation_flags,
        },
        base: SuggestBase {
            pool_avg_win_rate: base_avg,
            victim_slot,
            victim_pet,
            nemesis_label: worst.map(|o| o.label.clone()),
            top_loss_reason: top_loss.as_ref().map(|l| {
                format!("{}·{} ×{}击杀", l.killer_pet, l.killer_skill, l.kills)
            }),
        },
        unverified_note: "阶段一为启发式（图鉴口径 + 威胁清单）；仅 verified=true 的候选带引擎 Δ 胜率实证".into(),
        candidates,
    };
    std::fs::write(report_path, serde_json::to_string_pretty(&report)?)
        .with_context(|| format!("写建议报告失败: {}", report_path.display()))?;
    Ok(report)
}

fn stress_report_hash(path: &Path) -> String {
    crate::manifest::hash_file(path).unwrap_or_else(|_| "unreadable".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threat_aware_skills_pick_beating_types_first() {
        // 构造技能表：纯威力最高者不克威胁；克威胁者应被优先选中
        let mk = |name: &str, t: &str, cat: &str, power: i64| SkillRow {
            name: name.into(),
            type_name: Some(t.into()),
            category: Some(cat.into()),
            cost_base: None,
            power_value: Some(power),
            priority: None,
            max_hits: None,
            has_effects: None,
            transmission: None,
            has_burst: None,
            counter_type: None,
            is_combo: None,
            is_interrupt: None,
            is_charge_skill: None,
            is_swift: None,
            is_common: None,
            qiao_bian_scope: None,
            self_cooldown: None,
        };
        let atk = vec![
            mk("彗星", "normal", "magical", 240),
            mk("升龙咆哮", "dragon", "magical", 200),
            mk("天光", "light", "magical", 95),
            mk("虹光冲击", "light", "magical", 100),
            mk("吞噬", "normal", "physical", 150),
        ];
        let dark: Vec<ElementType> = vec![ElementType::Dark];
        let ghost_phantom = vec![ElementType::Ghost, ElementType::Phantom];
        let offender_defs = vec![dark, ghost_phantom];
        let picked = threat_aware_skills(&atk, &offender_defs, true);
        // 引擎克制表口径（CORR-BATTLE-013）：光克幽 AND 恶（Light→Ghost/Dark 均 2x）；
        // 普通零克制（彗星入列走的是余位威力补足路径，不是克制路径）
        assert!(
            picked.contains(&"虹光冲击".to_string()) || picked.contains(&"天光".to_string()),
            "光系克制技应在列: {picked:?}"
        );
        assert!(
            !(picked.contains(&"虹光冲击".to_string()) && picked.contains(&"天光".to_string())),
            "同属性不得重复占位: {picked:?}"
        );
        assert!(picked.len() <= 4, "{picked:?}");
        assert!(picked.len() >= 3, "余位应补足高威力技: {picked:?}");
        assert!(picked.contains(&"彗星".to_string()), "余位威力补足应含最高威力技: {picked:?}");
    }

    #[test]
    fn offenders_file_parses() {
        let raw = r#"{"version":1,"source":"curated","provenance":"用户口述 2026-09-24",
            "offenders":[{"pet_name":"银月狼王"},{"pet_name":"恶魔狼","threat_weight":0.8,"note":"低魔抗"}]}"#;
        let f: OffendersFile = serde_json::from_str(raw).unwrap();
        assert_eq!(f.offenders.len(), 2);
        assert_eq!(f.offenders[0].threat_weight, 1.0, "缺省权重 1.0");
        assert_eq!(f.offenders[1].threat_weight, 0.8);
    }
}
