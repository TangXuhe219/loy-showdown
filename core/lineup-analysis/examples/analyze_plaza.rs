//! 广场阵容批量分析（一次性诊断工具，不参与产品链路）。
//!
//! 用法：
//! `cargo run -p lineup-analysis --example analyze_plaza -- <plaza.json> <author_id> <out.json>`
//!
//! 输入 = 广场 API 返回的数组（含 `team_snapshot_json`）；输出 = 每支队伍的
//! `lineup_analysis/v1` 结果。威胁池取当前环境常见精灵（按图鉴真实种族值/技能），
//! 候选池留空（不做换宠建议），其余全部走真实引擎。
//!
//! ✅ 符合 L1-018（数值来自引擎，不在此重复规则）

use std::collections::HashMap;

use lineup_analysis::model::*;
use serde_json::{json, Value};

fn repo_json(path: &str) -> Value {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let text = std::fs::read_to_string(format!("{root}/{path}"))
        .unwrap_or_else(|e| panic!("读取 {path} 失败：{e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("解析 {path} 失败：{e}"))
}

fn load_skills() -> (HashMap<i64, SkillInput>, HashMap<String, SkillInput>) {
    let mut by_id = HashMap::new();
    let mut by_name = HashMap::new();
    let json = repo_json("assets/seed_data/skills.json");
    for skill in json["skills"].as_array().into_iter().flatten() {
        let id = skill["id"].as_i64().unwrap_or(0);
        let power = skill["power"]
            .as_object()
            .and_then(|p| p.get("value"))
            .and_then(|v| v.as_i64())
            .or_else(|| skill["power"].as_i64())
            .unwrap_or(0);
        let input = SkillInput {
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
        };
        if !input.name.is_empty() {
            by_name.entry(input.name.clone()).or_insert_with(|| input.clone());
        }
        by_id.insert(id, input);
    }
    (by_id, by_name)
}

fn form_skills(form: &Value, skills: &HashMap<i64, SkillInput>) -> Vec<SkillInput> {
    form["skills"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|link| {
            let id = link["skill_id"].as_i64()?;
            let mut skill = skills.get(&id)?.clone();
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

fn form_types(form: &Value) -> Vec<String> {
    [form["primary_type"].as_str(), form["secondary_type"].as_str()]
        .into_iter()
        .flatten()
        .map(str::to_string)
        .collect()
}

fn find_form<'a>(pets: &'a Value, uid: &str, name: &str) -> Option<&'a Value> {
    let mut fallback = None;
    for pet in pets["pets"].as_array().into_iter().flatten() {
        for form in pet["forms"].as_array().into_iter().flatten() {
            if !uid.is_empty() && form["form_uid"].as_str() == Some(uid) {
                return Some(form);
            }
            if form["pet_name"].as_str() == Some(name) {
                if form["form_type"].as_str() == Some("default") {
                    fallback = Some(form);
                } else if fallback.is_none() {
                    fallback = Some(form);
                }
            }
        }
    }
    fallback
}

fn nature_name(raw: &str) -> Option<NatureInput> {
    let short = raw.split_whitespace().next().unwrap_or("").trim();
    if short.is_empty() {
        None
    } else {
        Some(NatureInput { name: short.to_string() })
    }
}

/// 队伍快照的 IV 是 0..60（6 的倍数）；引擎契约只用 0 或 7..10，最多 3 项。
fn ivs_from(raw: &Value) -> Option<IvsInput> {
    let mut items: Vec<(String, u8)> = Vec::new();
    for key in ["hp", "attack", "magic_attack", "defense", "magic_defense", "speed"] {
        let v = raw.get(key).and_then(Value::as_i64).unwrap_or(0);
        let scaled = ((v.max(0) as f64) / 6.0).round() as u8;
        if (7..=10).contains(&scaled) {
            items.push((key.to_string(), scaled));
        }
    }
    items.sort_by(|a, b| b.1.cmp(&a.1));
    items.truncate(3);
    if items.is_empty() {
        return None;
    }
    let mut out = IvsInput::default();
    for (key, v) in items {
        match key.as_str() {
            "hp" => out.hp = v,
            "attack" => out.attack = v,
            "magic_attack" => out.magic_attack = v,
            "defense" => out.defense = v,
            "magic_defense" => out.magic_defense = v,
            "speed" => out.speed = v,
            _ => {}
        }
    }
    if out.is_valid() {
        Some(out)
    } else {
        None
    }
}

fn bloodline_from(raw: &str, types: &[String]) -> Option<BloodlineInput> {
    let raw = raw.trim();
    if raw.is_empty() || raw == "none" {
        return None;
    }
    if raw == "leader" {
        return Some(BloodlineInput { kind: "leader".into(), type_name: None, skill_uids: Vec::new() });
    }
    let ty = raw.strip_prefix("type:").unwrap_or(raw);
    Some(BloodlineInput {
        kind: "type".into(),
        type_name: Some(ty.to_string()),
        skill_uids: Vec::new(),
    })
        .filter(|_| !types.is_empty())
}

fn pet_input(
    member: &Value,
    slot: usize,
    form: &Value,
    skills_by_id: &HashMap<i64, SkillInput>,
    skills_by_name: &HashMap<String, SkillInput>,
) -> LineupPetInput {
    let learnable = form_skills(form, skills_by_id);
    let learnable_by_name: HashMap<&str, &SkillInput> =
        learnable.iter().map(|s| (s.name.as_str(), s)).collect();
    let mut equipped: Vec<SkillInput> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    for name in member["skills"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        let found = learnable_by_name
            .get(name)
            .map(|s| (*s).clone())
            .or_else(|| skills_by_name.get(name).cloned());
        match found {
            Some(skill) => equipped.push(skill),
            None => missing.push(name.to_string()),
        }
    }
    if !missing.is_empty() {
        eprintln!(
            "  [warn] {} 槽{} 技能未在图鉴/技能表命中：{:?}",
            member["pet_name"].as_str().unwrap_or("?"),
            slot,
            missing
        );
    }

    let types = form_types(form);
    let available_bloodlines = {
        let mut out = Vec::new();
        for ty in &types {
            out.push(BloodlineInput {
                kind: "type".into(),
                type_name: Some(ty.clone()),
                skill_uids: Vec::new(),
            });
        }
        out.push(BloodlineInput { kind: "leader".into(), type_name: None, skill_uids: Vec::new() });
        out
    };

    LineupPetInput {
        slot,
        form_uid: form["form_uid"].as_str().unwrap_or("").to_string(),
        pet_name: member["pet_name"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| form["pet_name"].as_str())
            .unwrap_or("")
            .to_string(),
        types,
        base_stats: stats_lite(form),
        level: Some(60),
        nature: nature_name(member["nature"].as_str().unwrap_or("")),
        ivs: ivs_from(&member["iv"]),
        bloodline: bloodline_from(member["bloodline"].as_str().unwrap_or(""), &form_types(form)),
        trait_name: form["trait"]["name"].as_str().map(str::to_string),
        skills: equipped,
        learnable_skills: learnable,
        available_bloodlines,
        provenance: Provenance {
            nature: "user_config".into(),
            ivs: "user_config".into(),
            bloodline: "user_config".into(),
            skills: "user_config".into(),
            trait_name: "catalog_default".into(),
        },
    }
}

fn threat_of(form: &Value, skills: &HashMap<i64, SkillInput>) -> team_advisor::ThreatV2 {
    let mut attack_skills: Vec<team_advisor::SkillLite> = form_skills(form, skills)
        .into_iter()
        .filter(|s| s.is_attack() && s.power > 0)
        .map(|s| s.to_skill_lite())
        .collect();
    attack_skills.sort_by(|a, b| b.power.cmp(&a.power).then(a.name.cmp(&b.name)));
    attack_skills.truncate(4);
    team_advisor::ThreatV2 {
        family_id: form["pokedex_no"].as_i64().unwrap_or(0),
        pet_name: form["pet_name"].as_str().unwrap_or("").to_string(),
        defensive_types: form_types(form),
        stats: stats_lite(form),
        attack_skills,
        nature_up: None,
        nature_down: None,
        talent_stats: Vec::new(),
    }
}

/// 当前环境常见威胁（来源：S5 天梯视频/时报 + 用户已发布队伍；仅作威胁池，不写死数值）。
const META_THREATS: &[&str] = &[
    "圣剑-Ⅹ",
    "古卷执政官",
    "冥古龙",
    "黑猫巫师",
    "火羽",
    "冰钻布鲁斯",
    "贝古斯",
    "罗隐",
    "夜枭",
    "霹雳迪迪",
    "帕帕斯卡",
    "水灵",
    "彩蝶鲨",
    "卡瓦重",
    "雪影娃娃",
    "饮雪狂兽",
    "花魁蜂后",
    "化蝶",
    "火神",
];

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let plaza_path = args
        .get(1)
        .cloned()
        .expect("用法：analyze_plaza <plaza.json> [author_id] [out.json]（author 省略 = 全部分析）");
    let author = args.get(2).cloned().unwrap_or_default();
    let out_path = args
        .get(3)
        .cloned()
        .unwrap_or_else(|| "plaza_analysis.json".to_string());

    let plaza: Value = serde_json::from_str(
        &std::fs::read_to_string(&plaza_path).expect("读 plaza.json 失败"),
    )
    .expect("plaza.json 不是合法 JSON");
    let pets = repo_json("assets/seed_data/pets.json");
    let (skills_by_id, skills_by_name) = load_skills();

    let mut threats = Vec::new();
    for name in META_THREATS {
        if let Some(form) = find_form(&pets, "", name) {
            let t = threat_of(form, &skills_by_id);
            if !t.attack_skills.is_empty() {
                threats.push(t);
            }
        } else {
            eprintln!("[warn] 威胁池未找到：{name}");
        }
    }
    eprintln!("威胁池 {} 只", threats.len());

    let mut out = Vec::new();
    for item in plaza.as_array().into_iter().flatten() {
        if !author.is_empty() && item["author_account_id"].as_str() != Some(author.as_str()) {
            continue;
        }
        let title = item["title"].as_str().unwrap_or("");
        eprintln!("分析：{title}");
        let snapshot: Value = serde_json::from_str(
            item["team_snapshot_json"].as_str().unwrap_or("{}"),
        )
        .unwrap_or_else(|_| json!({}));
        let mut team = Vec::new();
        for member in snapshot["members"].as_array().into_iter().flatten() {
            let name = member["pet_name"].as_str().unwrap_or("");
            let uid = member["pet_form_uid"].as_str().unwrap_or("");
            let Some(form) = find_form(&pets, uid, name) else {
                eprintln!("  [warn] 形态未找到：{name} / {uid}");
                continue;
            };
            let slot = member["slot_index"].as_u64().unwrap_or(team.len() as u64) as usize;
            team.push(pet_input(member, slot, form, &skills_by_id, &skills_by_name));
        }

        let input = LineupAnalysisInput {
            version: 1,
            source: AnalysisSource::Uploaded,
            config: AnalysisConfig::default(),
            resonance_magic_name: item["resonance_magic_name"].as_str().map(str::to_string),
            team,
            opponent: Vec::new(),
            threats: threats.clone(),
            candidates: Vec::new(),
        };
        let analysis = lineup_analysis::analyze(&input);
        out.push(json!({
            "id": item["id"],
            "title": title,
            "description": item["description"],
            "analysis": analysis,
        }));
    }

    std::fs::write(&out_path, serde_json::to_string_pretty(&out).unwrap())
        .expect("写输出失败");
    eprintln!("写入 {out_path}（{} 支）", out.len());
}
