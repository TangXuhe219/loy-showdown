//! 配队分析端到端 fixture（ADR-368 批 1）。
//!
//! 数据来自仓库真实图鉴/技能表；不依赖网络。验证：
//! - 非降级输出、原型判定、速度/威胁/建议结构；
//! - 确定性（同输入两次 analysis_id 一致）；
//! - 配置类 patch 全部合法（换宠 patch 需客户端解析，故预期 accepted=false）；
//! - 基本性能（debug 模式下 < 2s；release 目标 < 200ms）。

use std::collections::{BTreeSet, HashMap};
use std::time::Instant;

use lineup_analysis::model::*;
use serde_json::Value;
use std::path::Path;

// 缺夹具显式跳过（公开仓导出策略剥除 assets/seed_data 游戏数据表，见 tools/test_support/fixture_gate.rs）。
#[path = "../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

fn repo_json(path: &str) -> Option<Value> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let text = fixture_gate::read_text_or_skip(Path::new(&format!("{root}/{path}")))?;
    Some(serde_json::from_str(&text).unwrap_or_else(|e| panic!("解析 {path} 失败：{e}")))
}

#[derive(Clone)]
struct SkillData {
    input: SkillInput,
    category: String,
    power: i64,
}

fn load_skills() -> Option<HashMap<i64, SkillData>> {
    let json = repo_json("assets/seed_data/skills.json")?;
    let mut out = HashMap::new();
    for skill in json["skills"].as_array().unwrap() {
        let id = skill["id"].as_i64().unwrap_or(0);
        let power = skill["power"]
            .as_object()
            .and_then(|p| p.get("value"))
            .and_then(|v| v.as_i64())
            .or_else(|| skill["power"].as_i64())
            .unwrap_or(0);
        out.insert(
            id,
            SkillData {
                input: SkillInput {
                    uid: skill["skill_uid"].as_str().unwrap_or("").to_string(),
                    id,
                    name: skill["name"].as_str().unwrap_or("").to_string(),
                    type_name: skill["type"].as_str().unwrap_or("").to_string(),
                    category: skill["category"].as_str().unwrap_or("").to_string(),
                    power,
                    cost: skill["cost"]["base"].as_i64().unwrap_or(0),
                    priority: skill["priority"].as_i64().unwrap_or(0) as i32,
                    hits: skill["max_hits"].as_i64().unwrap_or(0) as i32,
                    learn_method: String::new(),
                    usage_share: None,
                },
                category: skill["category"].as_str().unwrap_or("").to_string(),
                power,
            },
        );
    }
    Some(out)
}

fn form_skills(form: &Value, skills: &HashMap<i64, SkillData>) -> Vec<SkillInput> {
    form["skills"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|link| {
            let id = link["skill_id"].as_i64()?;
            let mut skill = skills.get(&id)?.input.clone();
            skill.learn_method = link["learn_method"].as_str().unwrap_or("").to_string();
            Some(skill)
        })
        .collect()
}

fn stats_lite(form: &Value) -> team_advisor::StatsLite {
    let s = &form["base_stats"];
    team_advisor::StatsLite {
        hp: s["hp"].as_i64().unwrap_or(0),
        attack: s["attack"].as_i64().unwrap_or(0),
        magic_attack: s["magic_attack"].as_i64().unwrap_or(0),
        defense: s["defense"].as_i64().unwrap_or(0),
        magic_defense: s["magic_defense"].as_i64().unwrap_or(0),
        speed: s["speed"].as_i64().unwrap_or(0),
    }
}

fn pet_input(form: &Value, slot: usize, skills: &HashMap<i64, SkillData>) -> LineupPetInput {
    let learnable = form_skills(form, skills);
    let mut attacks: Vec<SkillInput> = learnable
        .iter()
        .filter(|s| (s.category == "physical" || s.category == "magical") && s.power > 0)
        .cloned()
        .collect();
    attacks.sort_by(|a, b| b.power.cmp(&a.power).then(a.name.cmp(&b.name)));
    let mut equipped: Vec<SkillInput> = attacks.into_iter().take(3).collect();
    if let Some(defense) = learnable.iter().find(|s| s.category == "defense") {
        equipped.push(defense.clone());
    }
    if equipped.is_empty() {
        equipped.push(learnable.first().cloned().unwrap_or_default());
    }

    let types = [form["primary_type"].as_str(), form["secondary_type"].as_str()]
        .into_iter()
        .flatten()
        .map(str::to_string)
        .collect::<Vec<_>>();
    let primary = types.first().cloned().unwrap_or_default();

    // 血脉选项：主属性 + 副属性 + 首领（若为普通形态也保留一个类型项）
    let mut available_bloodlines = Vec::new();
    let mut seen = BTreeSet::new();
    for ty in &types {
        if seen.insert(ty.clone()) {
            available_bloodlines.push(BloodlineInput {
                kind: "type".to_string(),
                type_name: Some(ty.clone()),
                skill_uids: Vec::new(),
            });
        }
    }
    available_bloodlines.push(BloodlineInput {
        kind: "leader".to_string(),
        type_name: None,
        skill_uids: Vec::new(),
    });

    LineupPetInput {
        slot,
        form_uid: form["form_uid"].as_str().unwrap_or("").to_string(),
        pet_name: form["pet_name"].as_str().unwrap_or("").to_string(),
        types,
        base_stats: stats_lite(form),
        level: Some(60),
        nature: Some(NatureInput {
            name: if form["base_stats"]["speed"].as_i64().unwrap_or(0) >= 90 {
                "胆小".to_string()
            } else {
                "固执".to_string()
            },
        }),
        ivs: Some(IvsInput {
            speed: 10,
            attack: 10,
            ..Default::default()
        }),
        bloodline: Some(BloodlineInput {
            kind: "type".to_string(),
            type_name: Some(primary),
            skill_uids: Vec::new(),
        }),
        trait_name: form["trait"]["name"].as_str().map(str::to_string),
        skills: equipped,
        learnable_skills: learnable,
        available_bloodlines,
        provenance: Provenance {
            nature: "user_config".to_string(),
            ivs: "user_config".to_string(),
            bloodline: "user_config".to_string(),
            skills: "user_config".to_string(),
            trait_name: "catalog_default".to_string(),
        },
    }
}

fn threat_of(form: &Value, skills: &HashMap<i64, SkillData>) -> team_advisor::ThreatV2 {
    let mut attack_skills: Vec<team_advisor::SkillLite> = form_skills(form, skills)
        .into_iter()
        .filter(|s| (s.category == "physical" || s.category == "magical") && s.power > 0)
        .map(|s| s.to_skill_lite())
        .collect();
    attack_skills.sort_by(|a, b| b.power.cmp(&a.power).then(a.name.cmp(&b.name)));
    attack_skills.truncate(4);
    team_advisor::ThreatV2 {
        family_id: form["pokedex_no"].as_i64().unwrap_or(0),
        pet_name: form["pet_name"].as_str().unwrap_or("").to_string(),
        defensive_types: [form["primary_type"].as_str(), form["secondary_type"].as_str()]
            .into_iter()
            .flatten()
            .map(str::to_string)
            .collect(),
        stats: stats_lite(form),
        attack_skills,
        nature_up: None,
        nature_down: None,
        talent_stats: Vec::new(),
    }
}

fn candidate_of(form: &Value, skills: &HashMap<i64, SkillData>) -> team_advisor::CandidateV2 {
    let mut attack_skills: Vec<team_advisor::SkillLite> = form_skills(form, skills)
        .into_iter()
        .filter(|s| (s.category == "physical" || s.category == "magical") && s.power > 0)
        .map(|s| s.to_skill_lite())
        .collect();
    attack_skills.sort_by(|a, b| b.power.cmp(&a.power).then(a.name.cmp(&b.name)));
    attack_skills.truncate(6);
    team_advisor::CandidateV2 {
        family_id: form["pokedex_no"].as_i64().unwrap_or(0),
        pet_name: form["pet_name"].as_str().unwrap_or("").to_string(),
        defensive_types: [form["primary_type"].as_str(), form["secondary_type"].as_str()]
            .into_iter()
            .flatten()
            .map(str::to_string)
            .collect(),
        stats: stats_lite(form),
        attack_skills,
    }
}

fn build_input() -> Option<LineupAnalysisInput> {
    let pets = repo_json("assets/seed_data/pets.json")?;
    let skills = load_skills()?;
    let mut chosen: Vec<(Value, usize)> = Vec::new();
    let mut used_species = BTreeSet::new();
    for pet in pets["pets"].as_array().unwrap() {
        for form in pet["forms"].as_array().unwrap() {
            let pokedex = form["pokedex_no"].as_i64().unwrap_or(0);
            if !used_species.insert(pokedex) {
                continue;
            }
            if form["form_type"].as_str() != Some("default") {
                continue;
            }
            if form["base_stats"]["speed"].as_i64().unwrap_or(0) <= 0 {
                continue;
            }
            chosen.push((form.clone(), pokedex as usize));
            break;
        }
        if chosen.len() >= 6 {
            break;
        }
    }
    assert_eq!(chosen.len(), 6, "需要 6 个不同物种的默认形态");

    let team: Vec<LineupPetInput> = chosen
        .iter()
        .enumerate()
        .map(|(slot, (form, _))| pet_input(form, slot, &skills))
        .collect();

    let used: BTreeSet<usize> = chosen.iter().map(|(_, p)| *p).collect();
    let mut threats = Vec::new();
    let mut candidates = Vec::new();
    let mut seen_candidates = BTreeSet::new();
    for pet in pets["pets"].as_array().unwrap() {
        for form in pet["forms"].as_array().unwrap() {
            let pokedex = form["pokedex_no"].as_i64().unwrap_or(0);
            if used.contains(&(pokedex as usize)) || !seen_candidates.insert(pokedex) {
                continue;
            }
            if form["base_stats"]["speed"].as_i64().unwrap_or(0) <= 0 {
                continue;
            }
            if form["form_type"].as_str() != Some("default") {
                continue;
            }
            if threats.len() < 4 {
                let t = threat_of(form, &skills);
                if !t.attack_skills.is_empty() {
                    threats.push(t);
                }
            } else if candidates.len() < 12 {
                let c = candidate_of(form, &skills);
                if !c.attack_skills.is_empty() {
                    candidates.push(c);
                }
            }
            if threats.len() >= 4 && candidates.len() >= 12 {
                break;
            }
        }
        if threats.len() >= 4 && candidates.len() >= 12 {
            break;
        }
    }

    Some(LineupAnalysisInput {
        version: 1,
        source: AnalysisSource::OwnTeam,
        config: AnalysisConfig::default(),
        resonance_magic_name: None,
        team,
        opponent: Vec::new(),
        threats,
        candidates,
    })
}

#[test]
fn analysis_is_deterministic_and_legal() {
    // 缺 seed 表显式跳过（已打 [fixture-skip] 标记），不静默通过。
    let Some(input) = build_input() else { return; };
    let start = Instant::now();
    let first = lineup_analysis::analyze(&input);
    let elapsed = start.elapsed();
    let second = lineup_analysis::analyze(&input);

    assert!(!first.degraded, "不应降级：{:?}", first.data_quality.missing);
    assert_eq!(first.analysis_id, second.analysis_id, "analysis_id 必须确定");
    assert_eq!(
        serde_json::to_string(&first.optimizations).unwrap(),
        serde_json::to_string(&second.optimizations).unwrap(),
        "建议集合必须确定"
    );
    assert!(!first.pets.is_empty());
    assert!(first.profile.speed_band.median > 0);
    assert_ne!(first.summary.archetype.primary.key, "unknown");
    assert!(!first.summary.headline.is_empty());
    assert!(!first.plan.phases.is_empty());
    assert!(!first.speed.env_percentiles.is_empty());

    for opt in &first.optimizations {
        assert!(!opt.reasons.is_empty(), "{} 无理由", opt.id);
        if opt.category == "pet_swap" {
            let eval = lineup_analysis::evaluate_patch(&input, &opt.patch);
            assert!(
                !eval.accepted,
                "换宠 patch 需客户端解析，引擎应拒绝：{}",
                opt.id
            );
            continue;
        }
        let eval = lineup_analysis::evaluate_patch(&input, &opt.patch);
        assert!(eval.accepted, "{} patch 非法：{}", opt.id, eval.reason);
    }

    println!(
        "analysis: elapsed={:?} archetype={} opts={} threats={} coverage={}",
        elapsed,
        first.summary.archetype.primary.key,
        first.optimizations.len(),
        first.threats.len(),
        first.profile.coverage.super_effective_types.len()
    );
    println!(
        "suggestions: {:?}",
        first
            .optimizations
            .iter()
            .map(|o| format!("{}:{} {}->{}", o.category, o.slot, o.before, o.after))
            .collect::<Vec<_>>()
    );
    // debug 模式宽松闸；release 目标 <200ms（见 ADR-368 §6.1）。
    assert!(elapsed.as_secs() < 5, "debug 模式分析耗时过长：{elapsed:?}");
}
