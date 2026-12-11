//! `lineup-analysis` — 配队分析引擎（ADR-368）。
//!
//! 实际实现效果：
//! - 输入一套阵容（自身/上传/敌方，允许残缺）→ 输出整队打法定位、速度线、威胁应答、
//!   精灵/性格/个体/血脉/技能的字段级建议（含可应用 patch）、投影与数据质量；
//! - 纯函数、零 IO；数值全部来自 `damage-core` / `team-advisor`（L1-018）；
//! - 三端（WASM/FFI/服务端）共用同一实现，禁止各端复制分析逻辑（L1-003/L1-016）。
//!
//! 已知近似见 `data_quality` 与数据债 `DBT-ANALYSIS-001..008`。

pub mod archetype;
pub mod damage_eval;
pub(crate) mod features;
pub mod hash;
pub mod matchup;
pub mod model;
pub mod optimize;
pub mod packages;
pub mod patch;
pub mod plan;
pub mod playbooks;
pub mod profile;
pub mod project;
pub mod rules;
pub(crate) mod shape;
pub mod speed;
pub mod stats;
pub mod tactics;
pub mod tags;
pub mod threat;

pub use model::*;
pub use patch::evaluate as evaluate_patch;

/// 契约版本标识（`analysis_id` 组成之一）。
pub fn contract_version() -> &'static str {
    model::CONTRACT
}

/// 引擎版本标识（便于缓存失效与跨端对拍）。
pub fn engine_rev() -> String {
    format!("lineup-analysis/{}", env!("CARGO_PKG_VERSION"))
}

fn sorted_input(input: &LineupAnalysisInput) -> LineupAnalysisInput {
    let mut next = input.clone();
    next.team.sort_by_key(|p| p.slot);
    next.opponent.sort_by_key(|p| p.slot);
    next
}

fn aggregate_data_quality(
    input: &LineupAnalysisInput,
    team: &[profile::ResolvedPet],
    opponent: &[profile::ResolvedPet],
) -> DataQuality {
    let mut dq = DataQuality::default();

    for pet in team {
        let prefix = format!("槽{}", pet.input.slot + 1);
        for item in &pet.data_quality {
            let msg = format!("{prefix}：{item}");
            if item.contains("未知") || item.contains("空槽") || item.contains("未配置") {
                dq.push_missing(msg);
            } else if item.contains("未收录") {
                dq.push_unsupported(msg);
            } else {
                dq.push_inferred(msg);
            }
        }
    }
    for pet in opponent {
        let prefix = format!("敌方槽{}", pet.input.slot + 1);
        for item in &pet.data_quality {
            let msg = format!("{prefix}：{item}");
            if item.contains("未知") || item.contains("空槽") || item.contains("未配置") {
                dq.push_missing(msg);
            } else if item.contains("未收录") {
                dq.push_unsupported(msg);
            } else {
                dq.push_inferred(msg);
            }
        }
    }

    if input.threats.is_empty() {
        dq.push_missing("未提供威胁池：威胁应答与针对性建议为空".to_string());
    }
    if input.candidates.is_empty() {
        dq.push_missing("未提供候选池：不出精灵替换建议".to_string());
    }
    if !input.opponent.is_empty() {
        let inferred_enemy_skills = input.opponent.iter().any(|p| {
            matches!(
                p.provenance.skills.as_str(),
                "usage_prior" | "protocol_observed" | "unknown" | ""
            )
        });
        if inferred_enemy_skills {
            dq.push_inferred(
                "敌方技能为使用率先验/已观测，不是真实携带（DBT-ANALYSIS-006）".to_string(),
            );
        }
    }

    dq.push_approximation("环境速度分位为图鉴口径，未按使用率加权（DBT-ANALYSIS-002）".to_string());
    dq.push_approximation(
        "性格/个体建议用阈值目标，不是全量对局模拟（DBT-ANALYSIS-003）".to_string(),
    );
    dq.push_approximation("技能功能标签由描述/桶表启发式生成（DBT-ANALYSIS-004）".to_string());
    dq.push_approximation("精灵替换复用 v2 反制引擎 Top-1（DBT-ANALYSIS-005）".to_string());
    dq.push_unsupported("特性条件型数值未进伤害阈值（DBT-ANALYSIS-001）".to_string());
    dq.push_unsupported("血脉隐藏被动未建模（DBT-ANALYSIS-007）".to_string());
    dq.push_approximation(
        "规则能力仅覆盖引擎已导出的 3 技能 / 8 特性；未覆盖项不臆造（DBT-ANALYSIS-010）"
            .to_string(),
    );
    dq
}

fn collect_rule_modifiers(team: &[profile::ResolvedPet]) -> Vec<RuleModifierOut> {
    let mut out = Vec::new();
    for pet in team.iter().filter(|p| !p.input.is_empty_slot()) {
        let trait_name = pet.input.trait_name.as_deref().unwrap_or("");
        if !trait_name.is_empty() {
            for cap in rules::trait_caps(trait_name) {
                out.push(RuleModifierOut {
                    kind: cap.kind().to_string(),
                    source: "trait".to_string(),
                    name: trait_name.to_string(),
                    slot: pet.input.slot,
                    pet: pet.input.pet_name.clone(),
                    detail: rules::detail(cap),
                    capability: serde_json::to_value(cap).unwrap_or(serde_json::Value::Null),
                });
            }
        }
        for skill in &pet.input.skills {
            for cap in rules::skill_caps(&skill.name) {
                out.push(RuleModifierOut {
                    kind: cap.kind().to_string(),
                    source: "skill".to_string(),
                    name: skill.name.clone(),
                    slot: pet.input.slot,
                    pet: pet.input.pet_name.clone(),
                    detail: rules::detail(cap),
                    capability: serde_json::to_value(cap).unwrap_or(serde_json::Value::Null),
                });
            }
        }
    }
    out.sort_by(|a, b| {
        a.slot
            .cmp(&b.slot)
            .then(a.source.cmp(&b.source))
            .then(a.name.cmp(&b.name))
    });
    out
}

/// 降级输出（解析失败/队伍为空；边界层使用，绝不 panic）。
pub fn degraded(reason: &str, source: &str) -> LineupAnalysis {
    let mut dq = DataQuality::default();
    dq.push_missing(reason.to_string());
    LineupAnalysis {
        version: LINEUP_ANALYSIS_VERSION,
        engine_rev: engine_rev(),
        analysis_id: hash::analysis_id(&format!("{}|{source}|{reason}", contract_version())),
        source: source.to_string(),
        degraded: true,
        summary: AnalysisSummary::default(),
        profile: TeamProfile::default(),
        team_shape: None,
        packages: Vec::new(),
        playbooks: Vec::new(),
        tactical: crate::model::TacticalProfile::default(),
        pets: Vec::new(),
        speed: SpeedSection::default(),
        threats: Vec::new(),
        matchup: None,
        plan: GamePlan::default(),
        optimizations: Vec::new(),
        projection: Projection::default(),
        rule_modifiers: Vec::new(),
        data_quality: dq,
        basis: format!("输入不足：{reason}；不输出任何建议。"),
    }
}

fn degraded_output(input: &LineupAnalysisInput, reason: &str) -> LineupAnalysis {
    degraded(reason, input.source.as_str())
}

/// 配队分析入口（纯函数）。
pub fn analyze(input: &LineupAnalysisInput) -> LineupAnalysis {
    let input = sorted_input(input);
    if input.team.iter().all(|p| p.is_empty_slot()) {
        return degraded_output(&input, "队伍为空");
    }

    let resolved = profile::resolve_team(&input.team, &input.config);
    let opponent_resolved = profile::resolve_team(&input.opponent, &input.config);
    let team_profile = profile::team_profile(&input.team, &resolved);
    let archetype = archetype::detect(
        &input.team,
        &resolved,
        &team_profile,
        !input.opponent.is_empty(),
    );
    let team_shape = shape::analyze(
        &input.team,
        &resolved,
        &team_profile,
        !input.opponent.is_empty(),
    );
    let rule_modifiers = collect_rule_modifiers(&resolved);
    let packages = packages::detect(&resolved);
    let playbooks = playbooks::match_for(&resolved, &packages, &archetype.primary.key);
    let threat_rows = threat::build(&resolved, &input.threats);
    let tactical = tactics::build(
        &resolved,
        &threat_rows,
        input.resonance_magic_name.as_deref(),
        stats::env_speeds(),
    );
    let speed = speed::build(
        &resolved,
        &opponent_resolved,
        !input.opponent.is_empty(),
        &rule_modifiers,
    );
    let optimizations =
        optimize::generate(&input, &resolved, &team_profile, &threat_rows, &packages);
    let projection = project::build(&input, &optimizations);
    let (game_plan, win_conditions, biggest_risk) = plan::build(
        &archetype,
        &team_profile,
        &resolved,
        &threat_rows,
        &opponent_resolved,
        !input.opponent.is_empty(),
    );
    let headline = plan::headline(&archetype, &team_profile, biggest_risk.as_deref());

    let pets: Vec<PetAnalysis> = resolved
        .iter()
        .map(|pet| PetAnalysis {
            slot: pet.input.slot,
            name: if pet.input.pet_name.is_empty() {
                format!("槽{}", pet.input.slot + 1)
            } else {
                pet.input.pet_name.clone()
            },
            form_uid: pet.input.form_uid.clone(),
            trait_name: pet.input.trait_name.clone(),
            trait_readiness: pet.trait_readiness.clone(),
            trait_role: pet.trait_role.clone(),
            level: pet.input.level_or(&input.config),
            stats: pet.stats.clone(),
            stats_range: pet.stats_range.clone(),
            speed: pet.speed,
            speed_percentile: pet.speed.and_then(stats::speed_percentile),
            attack_direction: profile::attack_direction(&pet.input),
            function_tags: pet.function_tags.clone(),
            trait_tags: pet.trait_tags.clone(),
            data_quality: pet.data_quality.clone(),
        })
        .collect();

    let canonical = serde_json::to_string(&input).unwrap_or_default();
    let analysis_id = hash::analysis_id(&format!(
        "{}|{}|{}",
        contract_version(),
        engine_rev(),
        canonical
    ));

    let mut data_quality = aggregate_data_quality(&input, &resolved, &opponent_resolved);
    if !packages.is_empty() {
        data_quality.push_approximation(
            "核心包按精灵名/特性名/技能名/属性识别（DBT-ANALYSIS-011）；未命中不猜".to_string(),
        );
    }
    if !playbooks.is_empty() {
        data_quality.push_approximation(
            "打法知识来自人工种子库（DBT-ANALYSIS-013）；不是实时抓取的社区内容".to_string(),
        );
    }
    let matchup = matchup::build(&input, &resolved, &opponent_resolved, &speed.order_mode);

    LineupAnalysis {
        version: LINEUP_ANALYSIS_VERSION,
        engine_rev: engine_rev(),
        analysis_id,
        source: input.source.as_str().to_string(),
        degraded: false,
        summary: AnalysisSummary {
            archetype,
            headline,
            win_conditions,
            biggest_risk,
        },
        profile: team_profile,
        team_shape,
        packages,
        playbooks,
        tactical,
        pets,
        speed,
        threats: threat_rows,
        matchup,
        plan: game_plan,
        optimizations,
        projection,
        rule_modifiers,
        data_quality,
        basis: "引擎确定性口径：属性/伤害来自 damage_core，威胁/精灵替换复用 team-advisor，\
                规则能力来自 battle-core 实现导出，核心包按名称/技能/特性识别；近似与未建模项见 data_quality（DBT-ANALYSIS-001..011）。"
            .to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_team_degrades_without_panic() {
        let input = LineupAnalysisInput::default();
        let out = analyze(&input);
        assert!(out.degraded);
        assert!(out.optimizations.is_empty());
        assert!(!out.data_quality.missing.is_empty());
    }

    #[test]
    fn embedded_tables_are_loaded() {
        let (skills, traits, forms) = tags::table_sizes();
        assert!(skills > 500, "skills={skills}");
        assert!(traits > 200, "traits={traits}");
        assert!(forms > 600, "forms={forms}");
    }

    #[test]
    fn nature_table_has_30() {
        assert_eq!(loy_showdown_lineup_code::nature_table().len(), 30);
    }
}
