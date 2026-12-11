//! 配队分析单元回归（ADR-368）：覆盖统计只认本队攻击属性、换人建议不自相矛盾。

use lineup_analysis::model::*;
use lineup_analysis::{profile, analyze};

fn pet_with_one_fire_skill() -> LineupPetInput {
    LineupPetInput {
        slot: 0,
        form_uid: "form1".to_string(),
        pet_name: "迪莫".to_string(),
        types: vec!["light".to_string()],
        base_stats: team_advisor::StatsLite {
            hp: 120,
            attack: 80,
            magic_attack: 100,
            defense: 105,
            magic_defense: 105,
            speed: 92,
        },
        level: Some(60),
        nature: Some(NatureInput { name: "胆小".to_string() }),
        ivs: Some(IvsInput { speed: 10, magic_attack: 10, ..Default::default() }),
        bloodline: Some(BloodlineInput { kind: "type".to_string(), type_name: Some("light".to_string()), skill_uids: vec![] }),
        trait_name: None,
        skills: vec![SkillInput {
            uid: "".to_string(),
            id: 1,
            name: "火花".to_string(),
            type_name: "fire".to_string(),
            category: "magical".to_string(),
            power: 60,
            cost: 2,
            priority: 0,
            hits: 1,
            learn_method: "level_up".to_string(),
            usage_share: None,
        }],
        learnable_skills: vec![],
        available_bloodlines: vec![],
        provenance: Provenance::default(),
    }
}

#[test]
fn coverage_uses_only_team_attack_types() {
    let team = vec![pet_with_one_fire_skill()];
    let cfg = AnalysisConfig::default();
    let resolved = profile::resolve_team(&team, &cfg);
    let profile = profile::team_profile(&team, &resolved);
    // 单火系攻击：克制覆盖应是火系能克制的属性子集，不能是 18/18。
    assert!(profile.coverage.super_effective_types.len() < 18);
    assert!(!profile.coverage.super_effective_types.is_empty());
    assert!(profile.coverage.super_effective_types.contains(&"草".to_string()));
}

fn pet_with_trait(
    slot: usize,
    name: &str,
    trait_name: Option<&str>,
    speed: i64,
    skill_uid: &str,
    skill_name: &str,
    skill_type: &str,
) -> LineupPetInput {
    let skill = SkillInput {
        uid: skill_uid.to_string(),
        id: slot as i64 + 1,
        name: skill_name.to_string(),
        type_name: skill_type.to_string(),
        category: "physical".to_string(),
        power: 80,
        cost: 2,
        priority: 0,
        hits: 1,
        learn_method: "level_up".to_string(),
        usage_share: None,
    };
    LineupPetInput {
        slot,
        form_uid: format!("form_{slot}"),
        pet_name: name.to_string(),
        types: vec![skill_type.to_string()],
        base_stats: team_advisor::StatsLite {
            hp: 100,
            attack: 100,
            magic_attack: 50,
            defense: 100,
            magic_defense: 100,
            speed,
        },
        level: Some(60),
        nature: Some(NatureInput { name: "固执".to_string() }),
        ivs: Some(IvsInput { speed: 10, attack: 10, ..Default::default() }),
        bloodline: Some(BloodlineInput { kind: "type".to_string(), type_name: Some(skill_type.to_string()), skill_uids: vec![] }),
        trait_name: trait_name.map(str::to_string),
        skills: vec![skill.clone()],
        learnable_skills: vec![skill],
        available_bloodlines: vec![],
        provenance: Provenance::default(),
    }
}

fn analyze_team(team: Vec<LineupPetInput>) -> LineupAnalysis {
    analyze(&LineupAnalysisInput {
        resonance_magic_name: None,
        version: 1,
        source: AnalysisSource::OwnTeam,
        config: AnalysisConfig::default(),
        team,
        opponent: vec![],
        threats: vec![],
        candidates: vec![],
    })
}

#[test]
fn late_game_trait_is_not_chosen_as_lead_only_because_fast() {
    // 恶魔狼「悲悯」：己方每只力竭 +30% 双攻——开局 0 层，速度再快也不该首发。
    let wolf = pet_with_trait(0, "恶魔狼", Some("悲悯"), 200, "0379182946038849", "连续毒针", "poison");
    let tank = pet_with_trait(1, "慢速坦克", None, 60, "0379182946038849", "连续毒针", "poison");
    let out = analyze_team(vec![wolf, tank]);
    assert_ne!(out.plan.lead.pet, "恶魔狼", "悲悯是后期成型，不应首发");
    assert!(
        out.plan.lead.reasons.iter().any(|r| r.contains("悲悯")),
        "首发理由应说明悲悯未成型：{:?}",
        out.plan.lead.reasons
    );
}

#[test]
fn poison_payoff_gets_enabler_plan_and_is_not_lead() {
    // 厉毒修萝「侵蚀」：敌方毒层数换连击；需要队友先铺毒，开局不是成型态。
    let payoff = pet_with_trait(0, "厉毒修萝", Some("侵蚀"), 180, "0379182946038849", "连续毒针", "poison");
    let enabler = pet_with_trait(1, "铺毒手", None, 70, "0379182946038849", "连续毒针", "poison");
    let out = analyze_team(vec![payoff, enabler]);
    assert_ne!(out.plan.lead.pet, "厉毒修萝", "侵蚀需要先铺毒，不应首发");
    assert!(
        out.summary
            .win_conditions
            .iter()
            .any(|w| w.kind == "enabler_payoff" || w.text.contains("铺") || w.text.contains("毒")),
        "应给出先铺毒再让侵蚀收尾的胜负手：{:?}",
        out.summary.win_conditions
    );
}

#[test]
fn engine_rule_capabilities_surface_in_report() {
    let mut fast = pet_with_trait(0, "速冻手", None, 180, "", "速冻", "ice");
    fast.skills[0].category = "status".to_string();
    fast.skills[0].power = 0;
    let mut dream = pet_with_trait(1, "筑梦手", None, 90, "", "筑梦", "normal");
    dream.skills[0].category = "status".to_string();
    dream.skills[0].power = 0;
    let out = analyze_team(vec![fast, dream]);

    assert!(
        out.rule_modifiers
            .iter()
            .any(|r| r.name == "速冻" && r.kind == "enemy_mark"),
        "速冻应导出 enemy_mark：{:?}",
        out.rule_modifiers
    );
    assert!(
        out.rule_modifiers
            .iter()
            .any(|r| r.name == "筑梦" && r.kind == "weather"),
        "筑梦应导出 weather：{:?}",
        out.rule_modifiers
    );
    assert_eq!(out.speed.order_mode, "inverted_if_dreamland");
    assert!(
        out.speed.notes.iter().any(|n| n.contains("减速")),
        "速度区应提示减速印记：{:?}",
        out.speed.notes
    );
}

#[test]
fn hudu_trait_is_modeled_and_surfaced() {
    // 用户 2026-11-20 梦境队（鸡麻麻带护犊）实机反馈：特性未收录材料。
    let hudu = pet_with_trait(0, "鸡麻麻", Some("护犊"), 100, "", "筑梦", "cute");
    let other = pet_with_trait(1, "星光狮", None, 120, "", "闪光弹", "electric");
    let out = analyze_team(vec![hudu, other]);

    assert!(
        out.rule_modifiers
            .iter()
            .any(|r| r.name == "护犊" && r.kind == "stat_scaling" && r.detail.contains("萌化")),
        "护犊应导出 stat_scaling 并说明萌化条件：{:?}",
        out.rule_modifiers
    );
    assert!(
        !out.data_quality
            .unsupported
            .iter()
            .any(|m| m.contains("护犊")),
        "护犊不应再出现在未建模清单：{:?}",
        out.data_quality.unsupported
    );
}

#[test]
fn switch_rule_never_suggests_swapping_to_same_pet() {
    let input = LineupAnalysisInput {
        version: 1,
        source: AnalysisSource::OwnTeam,
        config: AnalysisConfig::default(),
        resonance_magic_name: None,
        team: vec![pet_with_one_fire_skill()],
        opponent: vec![],
        threats: vec![team_advisor::ThreatV2 {
            family_id: 999,
            pet_name: "巨坦".to_string(),
            defensive_types: vec!["water".to_string()],
            stats: team_advisor::StatsLite {
                hp: 400,
                attack: 120,
                magic_attack: 120,
                defense: 200,
                magic_defense: 200,
                speed: 50,
            },
            attack_skills: vec![team_advisor::SkillLite {
                name: "水炮".to_string(),
                type_name: "water".to_string(),
                category: "magical".to_string(),
                power: 100,
            }],
            nature_up: None,
            nature_down: None,
            talent_stats: vec![],
        }],
        candidates: vec![],
    };
    let out = analyze(&input);
    assert!(!out.degraded);
    for rule in &out.plan.switch_rules {
        assert!(
            !rule.text.contains("换 迪莫 处理"),
            "不应建议换回同一只：{}",
            rule.text
        );
    }
}

#[test]
fn energy_ledger_counts_and_flags_missing_counters() {
    // 三只：全攻击无应对（待检查） / 0费填充+回能 / 应对技携带者。
    let skill = |name: &str, cat: &str, cost: i64| SkillInput {
        uid: "".to_string(),
        id: 0,
        name: name.to_string(),
        type_name: "normal".to_string(),
        category: cat.to_string(),
        power: if cat == "physical" || cat == "magical" { 50 } else { 0 },
        cost,
        priority: 0,
        hits: 1,
        learn_method: "level_up".to_string(),
        usage_share: None,
    };
    let mut attacker = pet_with_one_fire_skill();
    attacker.skills = vec![skill("重击", "physical", 3), skill("重击2", "physical", 3)];
    let mut filler = pet_with_one_fire_skill();
    filler.slot = 1;
    filler.pet_name = "填充手".to_string();
    filler.skills = vec![skill("抓挠", "physical", 0), skill("徒长", "status", 2)];
    let mut counter_user = pet_with_one_fire_skill();
    counter_user.slot = 2;
    counter_user.pet_name = "应对手".to_string();
    counter_user.skills = vec![skill("快速移动", "status", 1), skill("撞击", "physical", 2)];

    let team = vec![attacker, filler, counter_user];
    let resolved = profile::resolve_team(&team, &AnalysisConfig::default());
    let prof = profile::team_profile(&team, &resolved);
    let e = prof.energy;
    assert_eq!(e.zero_cost_pets, 1, "0 费填充精灵 = 填充手");
    assert_eq!(e.energy_recovery_pets, 1, "回能精灵 = 填充手（徒长）");
    assert_eq!(e.counter_skills, 1, "应对技 = 快速移动");
    let curve: Vec<(String, usize)> = e.cost_curve.iter().map(|b| (b.label.clone(), b.count)).collect();
    assert!(curve.contains(&("0".to_string(), 1)));
    // 全攻击无防御/状态/应对 ⇒ 待检查命中且带教学解释。
    let check = e.checks.iter().find(|c| c.pet == "迪莫").expect("迪莫应进待检查");
    assert!(check.issues.iter().any(|i| i.contains("无防御/状态技")));
    assert!(check.issues.iter().any(|i| i.contains("无应对技")));
    assert!(check.advice.contains("应对技先手"));
}

#[test]
fn archetype_golden_is_stable_after_feature_extraction() {
    // ADR-465 批 1 硬闸：抽 ShapeFeatures 不得改变原型判定。
    // golden 由改动前基线同输入实跑取得：hyper_offense 0.59 / confidence 0.77，无 secondary。
    let out = analyze_team(vec![pet_with_one_fire_skill()]);
    let primary = &out.summary.archetype.primary;
    assert_eq!(primary.key, "hyper_offense");
    assert!(
        (primary.score - 0.59).abs() < 1e-9,
        "score={}",
        primary.score
    );
    assert!(
        (primary.confidence - 0.77).abs() < 1e-9,
        "confidence={}",
        primary.confidence
    );
    assert!(
        out.summary.archetype.secondary.is_none(),
        "该 fixture 在 golden 中无 secondary"
    );
}

#[test]
fn team_shape_is_present_bounded_and_deterministic() {
    let out = analyze_team(vec![pet_with_one_fire_skill()]);
    let shape = out.team_shape.expect("非空队伍应有 team_shape");
    assert_eq!(shape.version, 1);
    assert_eq!(shape.shape_rev, "team-shape/1.0.0");
    assert_eq!(shape.calibration, "absolute_0_1");
    let keys: Vec<&str> = shape.axes.iter().map(|a| a.key.as_str()).collect();
    assert_eq!(
        keys,
        [
            "self_containment",
            "tempo",
            "burst",
            "bulk",
            "coverage",
            "resource"
        ]
    );
    for axis in &shape.axes {
        assert!(
            (0.0..=1.0).contains(&axis.value),
            "{}={}",
            axis.key,
            axis.value
        );
        assert!(!axis.evidence.is_empty(), "{} 应有 evidence", axis.key);
    }
    assert_eq!(shape.map.x, shape.axes[0].value);
    assert_eq!(shape.map.y, shape.axes[1].value);
    assert_eq!(shape.map.x_key, "self_containment");
    assert_eq!(shape.map.y_key, "tempo");

    let again = analyze_team(vec![pet_with_one_fire_skill()]);
    assert_eq!(
        serde_json::to_string(&shape).unwrap(),
        serde_json::to_string(&again.team_shape.unwrap()).unwrap(),
        "team_shape 必须确定"
    );
}

#[test]
fn empty_team_has_no_team_shape() {
    let out = analyze_team(vec![]);
    assert!(out.degraded);
    assert!(out.team_shape.is_none(), "空队不得补 0，必须缺失");
}
