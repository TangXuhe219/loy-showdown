//! 开局与整局计划：首发、前中后期、换人规则、胜负手、最大风险。
//!
//! 实际实现效果：基于原型 + 速度带 + 威胁应答表的确定性文案；不跑对局模拟。
//! 文案里的数字全部来自 profile/threats（引擎事实），LLM 只会在批 2 重写措辞。

use crate::model::{
    ArchetypeVerdict, GamePlan, LeadPlan, PlanPhase, SwitchRule, TeamProfile, ThreatRow,
    WinCondition,
};
use crate::profile::ResolvedPet;

fn answer_rank(row: &ThreatRow, slot: usize) -> i32 {
    row.answers
        .iter()
        .find(|a| a.slot == slot)
        .map(|a| match a.assessment.as_str() {
            "稳定解" => 4,
            "先手解" => 3,
            "互换" => 2,
            "可耗" => 1,
            _ => 0,
        })
        .unwrap_or(0)
}

fn lead_score(
    pet: &ResolvedPet,
    threats: &[ThreatRow],
    opponent: &[ResolvedPet],
    archetype: &ArchetypeVerdict,
) -> (f64, Vec<String>) {
    let mut score = 0.0;
    let mut reasons = Vec::new();
    for row in threats.iter().take(6) {
        let rank = answer_rank(row, pet.input.slot);
        score += rank as f64 * 0.8;
        if rank >= 3 {
            reasons.push(format!("对 {} 有{}", row.threat, if rank == 4 { "稳定解" } else { "先手解" }));
        }
    }
    if let Some(speed) = pet.speed {
        let opponent_max = opponent.iter().filter_map(|p| p.speed).max();
        let opponent_median = {
            let mut v: Vec<i64> = opponent.iter().filter_map(|p| p.speed).collect();
            v.sort_unstable();
            v.get(v.len() / 2).copied()
        };
        if let (Some(max), Some(median)) = (opponent_max, opponent_median) {
            if speed > max {
                score += 2.0;
                reasons.push(format!("速度 {speed} 快过对方最快 {max}"));
            } else if speed > median {
                score += 1.0;
                reasons.push(format!("速度 {speed} 快过对方中位 {median}"));
            }
        } else {
            // 无对手信息时，用环境分位做弱先验。
            let pct = crate::stats::speed_percentile(speed).unwrap_or(0.0);
            if pct >= 0.75 {
                score += 1.0;
                reasons.push(format!("速度 {speed} 处于环境 {:.0}% 分位", pct * 100.0));
            }
        }
    }
    if pet.function_tags.iter().any(|t| t == "priority") {
        score += 0.6;
        reasons.push("带先制技，开局有主动权".to_string());
    }
    if archetype.primary.key == "setup_sweep"
        && pet.function_tags.iter().any(|t| t.starts_with("setup_"))
    {
        score += 1.2;
        reasons.push("承担强化起手".to_string());
    }
    if archetype.primary.key == "stall"
        && pet.function_tags.iter().any(|t| t == "recovery")
    {
        score += 1.0;
        reasons.push("承担消耗/回复轴".to_string());
    }
    if let Some(answers) = threats.iter().map(|r| answer_rank(r, pet.input.slot)).max() {
        if answers >= 4 {
            score += 0.5;
        }
    }

    // 特性开局成熟度：速度快不等于适合首发。
    // 例：悲悯（己方每只力竭 +30% 双攻）是后期成型；侵蚀（敌方毒层数换连击）
    // 需要队友先铺毒。二者都不该因为速度高被推上首发。
    let trait_name = pet.input.trait_name.as_deref().unwrap_or("");
    match pet.trait_readiness.as_str() {
        "late_game" => {
            score -= 6.0;
            reasons.push(format!(
                "特性「{trait_name}」需要队友力竭/多回合后才成型，首发收益低"
            ));
        }
        "needs_setup" => {
            score -= 4.0;
            reasons.push(format!(
                "特性「{trait_name}」需要先铺状态/天气/印记，首发不是成型态"
            ));
        }
        "ready" => {
            if pet.trait_role == "enabler" {
                score += 0.8;
                reasons.push(format!("特性「{trait_name}」可为队伍先铺条件"));
            }
        }
        _ => {}
    }

    (score, reasons)
}

fn condition_label(cond: &crate::tags::TraitConditionEntry) -> String {
    match cond.kind.as_str() {
        "ally_fainted" => "队友力竭数".to_string(),
        "enemy_status_stacks" => format!("敌方{}层数", cond.value),
        "ally_status_stacks" => format!("己方{}层数", cond.value),
        "enemy_mark_stacks" => "敌方印记层数".to_string(),
        "ally_skill_type" => format!("己方{}系技能使用", cond.value),
        "weather" => "天气".to_string(),
        "turn_threshold" => format!("第{}回合后", cond.value),
        "self_hp_below" => "自身血量阈值".to_string(),
        "team_type_count" => format!("队伍{}系数量", cond.value),
        _ => cond.kind.clone(),
    }
}

/// 找一个能为该条件铺路的队友（按技能标签/属性；不做对局模拟）。
fn find_enabler(team: &[ResolvedPet], cond: &crate::tags::TraitConditionEntry) -> Option<String> {
    for pet in team.iter().filter(|p| !p.input.is_empty_slot()) {
        let hit = match cond.kind.as_str() {
            "enemy_status_stacks" => pet
                .input
                .skills
                .iter()
                .any(|s| crate::tags::skill_has_tag(&s.uid, &format!("status_{}", cond.value))),
            "enemy_mark_stacks" => pet
                .input
                .skills
                .iter()
                .any(|s| crate::tags::skill_has_tag(&s.uid, "hazard")),
            "weather" => pet
                .input
                .skills
                .iter()
                .any(|s| crate::tags::skill_has_tag(&s.uid, "weather")),
            "ally_skill_type" => pet
                .input
                .skills
                .iter()
                .any(|s| s.is_attack() && s.type_name == cond.value),
            _ => false,
        };
        if hit {
            return Some(pet.input.pet_name.clone());
        }
    }
    None
}

pub fn build(
    archetype: &ArchetypeVerdict,
    profile: &TeamProfile,
    team: &[ResolvedPet],
    threats: &[ThreatRow],
    opponent: &[ResolvedPet],
    include_opponent: bool,
) -> (GamePlan, Vec<WinCondition>, Option<String>) {
    let candidates: Vec<&ResolvedPet> = team
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .collect();
    let mut scored: Vec<(f64, &ResolvedPet, Vec<String>)> = candidates
        .iter()
        .map(|pet| {
            let (score, reasons) = lead_score(pet, threats, opponent, archetype);
            (score, *pet, reasons)
        })
        .collect();
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.1.input.slot.cmp(&b.1.input.slot))
    });

    let (lead, mut lead_reasons) = scored
        .first()
        .map(|(_, pet, reasons)| ((*pet).clone(), reasons.clone()))
        .unwrap_or_else(|| {
            (
                ResolvedPet {
                    input: Default::default(),
                    stats: None,
                    stats_range: None,
                    speed: None,
                    speed_min: None,
                    speed_max: None,
                    function_tags: Vec::new(),
                    trait_tags: Vec::new(),
                    trait_readiness: "unknown".to_string(),
                    trait_role: "unknown".to_string(),
                    trait_conditions: Vec::new(),
                    data_quality: Vec::new(),
                },
                Vec::new(),
            )
        });

    // 透明化「为什么不是它」：把未成型的后期/铺垫型特性明确写进首发理由，
    // 避免用户只看到「选了某只」却不知道为什么快的没选。
    for pet in team.iter().filter(|p| !p.input.is_empty_slot()) {
        if pet.input.slot == lead.input.slot {
            continue;
        }
        let trait_name = pet.input.trait_name.as_deref().unwrap_or("");
        let reason = match pet.trait_readiness.as_str() {
            "late_game" => Some(format!(
                "未选 {}：特性「{}」需要队友力竭/多回合后才成型，首发收益低",
                pet.input.pet_name, trait_name
            )),
            "needs_setup" => Some(format!(
                "未选 {}：特性「{}」需要先铺状态/天气/印记，首发不是成型态",
                pet.input.pet_name, trait_name
            )),
            _ => None,
        };
        if let Some(text) = reason {
            lead_reasons.push(text);
            if lead_reasons.len() >= 4 {
                break;
            }
        }
    }

    let lead_plan = LeadPlan {
        slot: lead.input.slot,
        pet: if lead.input.pet_name.is_empty() {
            "空槽".to_string()
        } else {
            lead.input.pet_name.clone()
        },
        reasons: lead_reasons.iter().take(3).cloned().collect(),
        confidence: if lead_reasons.is_empty() { 0.35 } else { 0.68 },
        source: "engine_heuristic".to_string(),
    };

    let biggest_risk = threats
        .iter()
        .find(|r| r.answers.is_empty())
        .map(|r| format!("对 {} 全队没有稳定解（无一只可杀或可接）", r.threat))
        .or_else(|| {
            threats
                .iter()
                .find(|r| r.answers.iter().all(|a| a.assessment == "无解"))
                .map(|r| format!("对 {} 全队应答偏弱", r.threat))
        })
        .or_else(|| {
            if profile.coverage.uncovered_types.is_empty() {
                None
            } else {
                Some(format!(
                    "对 {} 缺乏克制覆盖，容易被单点防守拖住",
                    profile.coverage.uncovered_types.join("、")
                ))
            }
        });

    let fastest = team
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .filter_map(|p| p.speed.map(|s| (s, p)))
        .max_by_key(|(s, _)| *s)
        .map(|(_, p)| p.input.pet_name.clone())
        .unwrap_or_else(|| "高速位".to_string());
    let setup_pet = team
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .find(|p| p.function_tags.iter().any(|t| t.starts_with("setup_")))
        .map(|p| p.input.pet_name.clone());
    let recovery_pet = team
        .iter()
        .filter(|p| !p.input.is_empty_slot())
        .find(|p| p.function_tags.iter().any(|t| t == "recovery"))
        .map(|p| p.input.pet_name.clone());

    let mut win_conditions = Vec::new();
    match archetype.primary.key.as_str() {
        "speed_control" => win_conditions.push(WinCondition {
            kind: "speed".to_string(),
            text: format!(
                "用 {} 的先手压制拿下第一只，逼对方换人后用先制/高速位收尾（速度带 {}-{}，环境 p75={}）",
                lead_plan.pet, profile.speed_band.min, profile.speed_band.max, profile.speed_band.p75
            ),
            slots: vec![lead_plan.slot],
        }),
        "setup_sweep" => win_conditions.push(WinCondition {
            kind: "setup".to_string(),
            text: match &setup_pet {
                Some(p) => format!(
                    "让 {} 在安全回合完成强化，再用强化后的输出推队；强化前避免与高威胁对攻",
                    p
                ),
                None => "靠强化技建立优势，但当前队伍缺少明确的强化起手".to_string(),
            },
            slots: setup_pet
                .as_ref()
                .and_then(|name| team.iter().find(|p| &p.input.pet_name == name))
                .map(|p| vec![p.input.slot])
                .unwrap_or_default(),
        }),
        "stall" => win_conditions.push(WinCondition {
            kind: "attrition".to_string(),
            text: match &recovery_pet {
                Some(p) => format!(
                    "用 {} 的回复/防御拖过对方爆发回合，靠消耗与换人累积优势；避免在对方强化完成前硬拼",
                    p
                ),
                None => "按消耗思路打，但当前队伍缺少稳定回复点".to_string(),
            },
            slots: recovery_pet
                .as_ref()
                .and_then(|name| team.iter().find(|p| &p.input.pet_name == name))
                .map(|p| vec![p.input.slot])
                .unwrap_or_default(),
        }),
        "weather" => win_conditions.push(WinCondition {
            kind: "weather".to_string(),
            text: "先开天气，再用天气下的主力输出压血线；天气回合结束前完成关键击杀".to_string(),
            slots: vec![],
        }),
        "hyper_offense" => win_conditions.push(WinCondition {
            kind: "tempo".to_string(),
            text: format!(
                "前两回合抢血线，用 {} 的高速/高威力技建立不可逆优势；避免拖到对方强化完成",
                fastest
            ),
            slots: vec![],
        }),
        _ => win_conditions.push(WinCondition {
            kind: "balance".to_string(),
            text: format!(
                "按威胁应答表逐只处理：先解决 {}，保留 {} 作为收尾；不追求一波推完",
                threats
                    .first()
                    .map(|r| r.threat.clone())
                    .unwrap_or_else(|| "最高威胁".to_string()),
                fastest
            ),
            slots: vec![],
        }),
    }
    if let Some(second) = &archetype.secondary {
        win_conditions.push(WinCondition {
            kind: "secondary".to_string(),
            text: format!(
                "副原型「{}」提供第二条赢法：{}",
                second.label,
                second
                    .evidence
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "按能量/换人节奏调整".to_string())
            ),
            slots: vec![],
        });
    }

    // 特性联动：payoff 精灵 + 能铺条件的队友（如「先铺毒 → 侵蚀连击滚起来」）。
    'payoff_loop: for pet in team.iter().filter(|p| !p.input.is_empty_slot()) {
        if pet.trait_role != "payoff" {
            continue;
        }
        if !matches!(pet.trait_readiness.as_str(), "late_game" | "needs_setup") {
            continue;
        }
        let trait_name = pet.input.trait_name.as_deref().unwrap_or("特性");
        for cond in &pet.trait_conditions {
            if let Some(enabler) = find_enabler(team, cond) {
                if enabler == pet.input.pet_name {
                    continue;
                }
                let enabler_slot = team
                    .iter()
                    .find(|p| p.input.pet_name == enabler)
                    .map(|p| p.input.slot);
                let mut slots = vec![pet.input.slot];
                if let Some(slot) = enabler_slot {
                    slots.push(slot);
                }
                win_conditions.push(WinCondition {
                    kind: "enabler_payoff".to_string(),
                    text: format!(
                        "先用 {} 铺「{}」，再让 {} 上场收尾（{} 的特性「{}」此时才成型）；不要因为 {} 速度快就让它首发",
                        enabler,
                        condition_label(cond),
                        pet.input.pet_name,
                        pet.input.pet_name,
                        trait_name,
                        pet.input.pet_name
                    ),
                    slots,
                });
                break 'payoff_loop;
            }
            if cond.kind == "ally_fainted" {
                win_conditions.push(WinCondition {
                    kind: "late_game".to_string(),
                    text: format!(
                        "{} 是后期成型点（特性「{}」依赖{}）：先让弱势位完成交换/吃伤害，再让它上场接管",
                        pet.input.pet_name,
                        trait_name,
                        condition_label(cond)
                    ),
                    slots: vec![pet.input.slot],
                });
                break 'payoff_loop;
            }
        }
    }

    let key_risk = biggest_risk
        .clone()
        .unwrap_or_else(|| "暂未发现结构性硬伤".to_string());

    let phases = vec![
        PlanPhase {
            phase: "opening".to_string(),
            text: format!(
                "首发 {}：{}；目标是{}",
                lead_plan.pet,
                lead_plan
                    .reasons
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "按速度/威胁应答选出的最稳起点".to_string()),
                if threats.is_empty() {
                    "先读出对方配置".to_string()
                } else {
                    format!("处理 {}", threats[0].threat)
                }
            ),
        },
        PlanPhase {
            phase: "mid".to_string(),
            text: format!(
                "按威胁应答表推进：优先处理 {}；保留 {} 的血线作为收尾",
                threats
                    .first()
                    .map(|r| r.threat.clone())
                    .unwrap_or_else(|| "对方核心".to_string()),
                fastest
            ),
        },
        PlanPhase {
            phase: "end".to_string(),
            text: format!("用 {} 收尾；注意：{}", fastest, key_risk),
        },
    ];

    let mut switch_rules = Vec::new();
    for row in threats.iter().take(3) {
        let weak = row
            .answers
            .iter()
            .find(|a| a.assessment == "无解")
            .map(|a| a.pet.clone());
        if let Some(weak) = weak {
            let best = row
                .answers
                .first()
                .map(|a| a.pet.clone())
                .unwrap_or_default();
            // 只有同一只精灵时没有替代换人方案，不输出自相矛盾的「换回自己」建议。
            if !best.is_empty() && best != weak {
                switch_rules.push(SwitchRule {
                    text: format!("遇到 {} 时不要硬留 {}，换 {} 处理", row.threat, weak, best),
                });
            }
        }
    }
    if include_opponent && !opponent.is_empty() {
        let opp_lead = opponent
            .iter()
            .filter(|p| !p.input.is_empty_slot())
            .max_by_key(|p| p.input.base_stats.speed)
            .map(|p| p.input.pet_name.clone())
            .unwrap_or_else(|| "对方首发".to_string());
        switch_rules.push(SwitchRule {
            text: format!("对方大概率首发 {}，我方按上表选择首发；若被克制先换联防", opp_lead),
        });
    }

    let plan = GamePlan {
        lead: lead_plan,
        phases,
        switch_rules,
        key_risks: biggest_risk.iter().cloned().collect(),
    };

    (plan, win_conditions, biggest_risk)
}

pub fn headline(archetype: &ArchetypeVerdict, profile: &TeamProfile, risk: Option<&str>) -> String {
    let speed = &profile.speed_band;
    let mut text = format!(
        "这套阵容偏「{}」：速度带 {}-{}（中位 {}），克制覆盖 {} 个属性，功能上强化 {} / 回复 {} / 先制 {}。",
        archetype.primary.label,
        speed.min,
        speed.max,
        speed.median,
        profile.coverage.super_effective_types.len(),
        profile.functions.setup,
        profile.functions.recovery,
        profile.functions.priority
    );
    if let Some(risk) = risk {
        text.push_str(&format!("最大风险：{risk}。"));
    }
    text
}
