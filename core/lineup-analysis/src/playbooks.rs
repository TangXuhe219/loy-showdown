//! 打法知识种子库（ADR-368 P4 首批）。
//!
//! 只做**检索**：把人工整理的 `lineup_playbook/v1` 按核心包 / 签名精灵 / 签名技能 /
//! 原型匹配到当前队伍，输出 top-3 与匹配理由。LLM 叙事与用户发布的知识条目由后续批接入；
//! 本模块不调用网络、不训练、不把描述文本当规则真值。
//!
//! ✅ 符合 L1-003（纯逻辑）/ L1-016（单一实现）/ L1-019（种子库为人工口径，显式标注 confidence）

use serde::Deserialize;

use crate::model::{PlaybookMatchOut, TeamPackageOut};
use crate::profile::ResolvedPet;

const SEED_JSON: &str = include_str!("../../../assets/seed_data/lineup_playbooks.json");

/// 最低命中分：至少「2 只签名精灵 / 2 个签名技能 / 核心包命中」之一。
/// 单只签名精灵（score=2）只说明「有点像」，把整段打法讲给用户会误导（2026-11-21 实测：
/// 蓝莎水队被匹配到虫/狼王、火神队被匹配到虫奉献）。
const MIN_MATCH_SCORE: i32 = 4;

#[derive(Debug, Default, Deserialize)]
struct SeedFile {
    #[serde(default)]
    playbooks: Vec<SeedEntry>,
}

#[derive(Debug, Default, Deserialize)]
struct SeedEntry {
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    archetype: String,
    #[serde(default)]
    confidence: String,
    #[serde(default)]
    win_condition: String,
    #[serde(default)]
    opening_plan: String,
    #[serde(default)]
    lead_rule: String,
    #[serde(default)]
    package_ids: Vec<String>,
    #[serde(default)]
    signature_pets: Vec<String>,
    #[serde(default)]
    signature_skills: Vec<String>,
}

fn seed() -> SeedFile {
    serde_json::from_str(SEED_JSON).unwrap_or_default()
}

/// 按当前队伍匹配种子库；score=0 不输出，按分数降序、id 升序取 top-3。
pub fn match_for(
    team: &[ResolvedPet],
    packages: &[TeamPackageOut],
    archetype_key: &str,
) -> Vec<PlaybookMatchOut> {
    let seed = seed();
    if seed.playbooks.is_empty() {
        return Vec::new();
    }
    let pet_names: Vec<&str> = team
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .map(|p| p.input.pet_name.as_str())
        .collect();
    let skill_names: Vec<&str> = team
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .flat_map(|p| p.input.skills.iter().map(|s| s.name.as_str()))
        .collect();
    let package_ids: Vec<&str> = packages.iter().map(|p| p.id.as_str()).collect();

    let mut out = Vec::new();
    for entry in seed.playbooks {
        let mut score = 0i32;
        let mut why = Vec::new();
        let mut package_hit = false;

        for id in &entry.package_ids {
            if package_ids.iter().any(|p| p == id) {
                package_hit = true;
                score += 6;
                why.push(format!("核心包匹配：{id}"));
            }
        }
        let mut pet_hits = 0;
        for name in &entry.signature_pets {
            if pet_names.iter().any(|p| p == name) {
                pet_hits += 1;
            }
        }
        if pet_hits > 0 {
            score += pet_hits * 2;
            why.push(format!("签名精灵命中 {pet_hits} 只"));
        }
        let mut skill_hits = 0;
        for name in &entry.signature_skills {
            if skill_names.iter().any(|s| s == name) {
                skill_hits += 1;
            }
        }
        if skill_hits > 0 {
            score += skill_hits * 2;
            why.push(format!("签名技能命中 {skill_hits} 个"));
        }
        if !entry.archetype.is_empty() && entry.archetype == archetype_key {
            score += 1;
            why.push("原型匹配".to_string());
        }
        if score < MIN_MATCH_SCORE {
            continue;
        }
        // 证据强度：至少要「核心包」或「3 只签名精灵」或「2 精灵 + 1 技能」或「3 技能」。
        // 单精灵+单技能只是巧合（龙威队被水核、火神队被翼王轮转误匹配）。
        let strong = package_hit
            || pet_hits >= 3
            || (pet_hits >= 2 && skill_hits >= 1)
            || skill_hits >= 3;
        if !strong {
            continue;
        }
        out.push(PlaybookMatchOut {
            id: entry.id,
            title: entry.title,
            archetype: entry.archetype,
            confidence: entry.confidence,
            score,
            why,
            win_condition: entry.win_condition,
            opening_plan: entry.opening_plan,
            lead_rule: entry.lead_rule,
        });
    }
    out.sort_by(|a, b| b.score.cmp(&a.score).then(a.id.cmp(&b.id)));
    out.truncate(3);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        AnalysisConfig, LineupPetInput, SkillInput, TeamPackageOut,
    };
    use crate::profile::resolve_team;
    use team_advisor::StatsLite;

    fn pet(slot: usize, name: &str, trait_name: &str, skills: &[&str]) -> LineupPetInput {
        LineupPetInput {
            slot,
            form_uid: format!("form_{slot}"),
            pet_name: name.to_string(),
            base_stats: StatsLite {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            trait_name: Some(trait_name.to_string()),
            skills: skills
                .iter()
                .map(|n| SkillInput {
                    name: n.to_string(),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn seed_loads_and_poison_team_matches() {
        let team = vec![
            pet(0, "裘卡", "蚀刻", &[]),
            pet(1, "翡翠水母", "扩散侵蚀", &[]),
            pet(2, "厉毒修萝", "侵蚀", &["毒针"]),
        ];
        let resolved = resolve_team(&team, &AnalysisConfig::default());
        let packages = vec![TeamPackageOut {
            id: "poison".to_string(),
            name: "毒队".to_string(),
            ..Default::default()
        }];
        let out = match_for(&resolved, &packages, "stall");
        assert!(!out.is_empty(), "毒队应命中种子库");
        assert_eq!(out[0].id, "poison-attrition");
        assert!(out[0].why.iter().any(|w| w.contains("核心包")));
    }

    #[test]
    fn single_signature_does_not_match_a_whole_playbook() {
        // 单只签名精灵只说明「有点像」；把整段打法讲给用户会误导（MIN_MATCH_SCORE=4）。
        let team = vec![pet(0, "迪莫", "最好的伙伴", &[])];
        let resolved = resolve_team(&team, &AnalysisConfig::default());
        assert!(match_for(&resolved, &[], "balance").is_empty());

        let team2 = vec![pet(0, "无名", "未知特性", &[])];
        let resolved2 = resolve_team(&team2, &AnalysisConfig::default());
        assert!(match_for(&resolved2, &[], "unknown").is_empty());
    }
}
