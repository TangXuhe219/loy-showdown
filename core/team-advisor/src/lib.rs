//! 队伍编辑建议引擎（ADR-040 · 总纲方案 D「确定性大脑」）。
//!
//! ## 实际实现效果
//! - **纯函数 / 零 IO**（F12 无状态 reducer / L2-004 可脱离平台单测）：输入阵容成员与
//!   候选池的**属性摘要**（攻击技能属性集 + 防御属性），输出 [`EditProposal`]（op 列表 + 依据）；
//!   引擎不消费技能目录 / 图鉴 / 统计——由客户端从自有数据装配（D4，FFI/WASM 边界零大对象）。
//! - **打分语义** = Web `teamAnalysis.ts::recommendOne` 的 Core 固化（补打击面：候选攻击属性
//!   2x 克制最多「全队未覆盖属性」者胜；同分取候选序首个——确定性）；克制表读引擎
//!   `damage_core::type_chart::full_type_chart()`（NC-2 / L1-018 唯一真相源，服务端不复刻）。
//! - **属性名口径** = 引擎英文小写（`cute` / `phantom` / `machine` / `light`…），客户端装配时
//!   自行映射自有目录口径（D3）。
//! - **依据与降级（L1-019）**：`basis` 固定标注「本地图鉴口径，无对局统计依据」；无候选得分
//!   >0 时返回空 `ops` + 原因尾注——禁止空建议冒充提案。
//! - **首期操作集**：仅 `set_slot_pet`（D2）；`ops` 为数组契约，二期扩配置类 op 零破坏。
//! - **统计增强 / 推荐配置 op**：留二期（ADR-040 Q-A / Q-B）。

use damage_core::element_type::ElementType;
use damage_core::type_chart::full_type_chart;
use damage_core::TypeEffectiveness;
use serde::{Deserialize, Serialize};

/// 契约版本（`EditProposal.version`）。
pub const PROPOSAL_VERSION: u32 = 1;
/// 契约版本（`CounterPickProposal.version`，ADR-060 v1.3 / AD-6·AD-10）。
pub const COUNTER_PICK_VERSION: u32 = 1;

/// 编辑意图（D6，首期两值）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EditIntent {
    /// 补空位：uncovered = 全队当前未覆盖属性。
    #[default]
    FillEmptySlot,
    /// 针对某属性优化：目标属性未被覆盖时强制计入必克集合。
    OptimizeVsType { target_type: String },
}

impl EditIntent {
    /// 意图标识（`EditProposal.intent` 回显）。
    pub fn as_str(&self) -> &'static str {
        match self {
            EditIntent::FillEmptySlot => "fill_empty_slot",
            EditIntent::OptimizeVsType { .. } => "optimize_vs_type",
        }
    }
}

/// 阵容成员属性摘要（已有上阵精灵）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MemberInput {
    /// 防御属性（1~2 个）。
    #[serde(default)]
    pub defensive_types: Vec<String>,
    /// 已选攻击技能属性集（category ∈ physical/magical）。
    #[serde(default)]
    pub attack_skill_types: Vec<String>,
}

/// 候选池条目（图鉴家族级）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CandidateInput {
    pub family_id: i64,
    /// 家族全形态合并去重后的攻击属性集。
    #[serde(default)]
    pub attack_skill_types: Vec<String>,
}

/// 引擎输入（FFI/WASM 调用方装配）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AdvisorInput {
    #[serde(default)]
    pub members: Vec<MemberInput>,
    #[serde(default)]
    pub candidates: Vec<CandidateInput>,
    /// 已上阵家族（同家族排除）。
    #[serde(default)]
    pub exclude_family_ids: Vec<i64>,
    /// 「换一个」临时排除。
    #[serde(default)]
    pub rotate_family_ids: Vec<i64>,
    #[serde(default = "default_intent")]
    pub intent: EditIntent,
}

fn default_intent() -> EditIntent {
    EditIntent::FillEmptySlot
}

/// 提案操作（首期仅 `set_slot_pet`；`ops` 数组契约支持二期扩枚举）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProposalOp {
    /// 操作类型（首期恒 `"set_slot_pet"`；目标槽位由客户端按自身空槽状态决定）。
    pub op: String,
    pub family_id: i64,
    /// 可克制的未覆盖属性数（评分）。
    pub score: i64,
    /// 该候选可克制的未覆盖属性（diff 预览展示）。
    pub super_effective: Vec<String>,
    /// 可读依据。
    pub reason: String,
}

/// 编辑提案（三端同名同义契约真相源，§6.2）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditProposal {
    pub version: u32,
    pub intent: String,
    /// 依据口径（D7）：固定标注「本地图鉴口径，无对局统计依据」；无建议时追加原因尾注。
    pub basis: String,
    /// 全队当前未覆盖属性（分析面板可直接消费）。
    pub uncovered: Vec<String>,
    /// 首期 ≤1；空 = 无建议。
    pub ops: Vec<ProposalOp>,
}

/// 引擎 18 属性全集（防御面迭代序；顺序不影响结果——覆盖为集合语义）。
/// 口径 = `damage_core::ElementType` 全变体（与 battle-server T5 `element_name` 逐字一致，
/// 无 Psychic——本游戏属性系为 Cute/Phantom/Machine/Light 等 18 系）。
pub const ALL_TYPES: [ElementType; 18] = [
    ElementType::Normal,
    ElementType::Grass,
    ElementType::Fire,
    ElementType::Water,
    ElementType::Light,
    ElementType::Ground,
    ElementType::Ice,
    ElementType::Dragon,
    ElementType::Electric,
    ElementType::Poison,
    ElementType::Bug,
    ElementType::Fighting,
    ElementType::Flying,
    ElementType::Cute,
    ElementType::Ghost,
    ElementType::Dark,
    ElementType::Machine,
    ElementType::Phantom,
];

/// 引擎英文小写名 → 属性（未知名忽略——输入是客户端装配的摘要，容忍脏值不 panic）。
pub fn parse_type(name: &str) -> Option<ElementType> {
    use ElementType::*;
    Some(match name.trim().to_lowercase().as_str() {
        "normal" => Normal,
        "grass" => Grass,
        "fire" => Fire,
        "water" => Water,
        "light" => Light,
        "ground" => Ground,
        "ice" => Ice,
        "dragon" => Dragon,
        "electric" => Electric,
        "poison" => Poison,
        "bug" => Bug,
        "fighting" => Fighting,
        "flying" => Flying,
        "cute" => Cute,
        "ghost" => Ghost,
        "dark" => Dark,
        "machine" => Machine,
        "phantom" => Phantom,
        _ => return None,
    })
}

/// 属性 → 中文名标签（提案 `reason` / `super_effective` 展示用）。
fn type_label(et: ElementType) -> String {
    et.label().to_string()
}

/// 全队覆盖面计算（suggest_edit 与 suggest_counter_pick 共用，L2-011）。
/// 返回按 ALL_TYPES 序的未覆盖防守属性集。
pub fn compute_uncovered(members: &[MemberInput]) -> Vec<ElementType> {
    let chart = full_type_chart();
    let mut covered = [false; 18];
    for member in members {
        for atk_name in &member.attack_skill_types {
            let Some(atk) = parse_type(atk_name) else {
                continue;
            };
            for (i, def) in ALL_TYPES.iter().enumerate() {
                let eff = chart.effectiveness_of(atk, *def);
                if matches!(eff, TypeEffectiveness::Weak | TypeEffectiveness::Normal) {
                    covered[i] = true;
                }
            }
        }
    }
    ALL_TYPES
        .iter()
        .copied()
        .enumerate()
        .filter(|(i, _)| !covered[*i])
        .map(|(_, et)| et)
        .collect()
}

/// 编辑建议入口（纯函数）。
pub fn suggest_edit(input: &AdvisorInput) -> EditProposal {
    let chart = full_type_chart();

    // ① 全队覆盖面（成员攻击技能属性 × 18 防守属性）
    let mut uncovered: Vec<ElementType> = compute_uncovered(&input.members);

    // ② 意图：针对某属性优化 → 目标属性未被覆盖时强制计入必克集合
    if let EditIntent::OptimizeVsType { target_type } = &input.intent {
        if let Some(target) = parse_type(target_type) {
            let already = uncovered.contains(&target);
            if !already {
                uncovered.push(target);
            }
        }
        // 目标属性非法 / 已覆盖：不额外加入（按普通补空位语义走，不报错——意图是软性引导）
    }

    // ③ 候选打分（recommendOne 语义固化）
    let mut best: Option<(i64, i64, Vec<ElementType>)> = None; // (family_id, score, se_types)
    'candidates: for cand in &input.candidates {
        if input.exclude_family_ids.contains(&cand.family_id)
            || input.rotate_family_ids.contains(&cand.family_id)
        {
            continue;
        }
        let atk_types: Vec<ElementType> =
            cand.attack_skill_types.iter().filter_map(|n| parse_type(n)).collect();
        if atk_types.is_empty() {
            continue;
        }
        let mut score = 0i64;
        let mut se_types: Vec<ElementType> = Vec::new();
        for def in &uncovered {
            for atk in &atk_types {
                if chart.effectiveness_of(*atk, *def) == TypeEffectiveness::Weak {
                    score += 1;
                    se_types.push(*def);
                    break;
                }
            }
        }
        if score == 0 {
            continue 'candidates;
        }
        // 同分取首个（候选序确定性）；严格更大才替换
        if best.as_ref().map_or(true, |(_, s, _)| score > *s) {
            best = Some((cand.family_id, score, se_types));
        }
    }

    // ④ 装配提案（依据与降级显式，L1-019）
    let uncovered_labels: Vec<String> = uncovered.iter().map(|et| type_label(*et)).collect();
    let (ops, basis_tail) = match best {
        Some((family_id, score, se_types)) => {
            let se_labels: Vec<String> = se_types.iter().map(|et| type_label(*et)).collect();
            let reason = format!(
                "补打击面：可克制当前未覆盖属性 {}（{score} 项）",
                se_labels.join("、")
            );
            (
                vec![ProposalOp {
                    op: "set_slot_pet".to_string(),
                    family_id,
                    score,
                    super_effective: se_labels,
                    reason,
                }],
                String::new(),
            )
        }
        None => {
            let why = if uncovered_labels.is_empty() {
                "全队打击面已全覆盖，无补打击面需求"
            } else {
                "当前候选池无能补打击面的精灵"
            };
            (Vec::new(), format!("；{why}"))
        }
    };

    EditProposal {
        version: PROPOSAL_VERSION,
        intent: input.intent.as_str().to_string(),
        basis: format!("本地图鉴口径，无对局统计依据{basis_tail}"),
        uncovered: uncovered_labels,
        ops,
    }
}

// ───────────────────────────────────────────────────────────────
// 反制推荐（ADR-060 v1.3 · AD-6 阶段一 / AD-10 热门威胁维度）
//
// 与 suggest_edit（补打击面）并行的第二条推荐通道：针对**热门威胁精灵**
// （V0 curated 清单 → V1 使用率 → V2 使用率×对位胜率，AD-10 阶梯）四维打分。
// 纯函数零 IO；既有 suggest_edit 不动（B 类演进不删不改）。
// ───────────────────────────────────────────────────────────────

/// 四维权重（克热门为主轴；六维端针对/抗热门次之；补打击面为辅）。
pub const W_OFFENSIVE: f64 = 3.0;
pub const W_DEFENSIVE: f64 = 1.5;
pub const W_STAT_SIDE: f64 = 1.0;
pub const W_COVERAGE: f64 = 0.5;

/// 威胁精灵摘要（调用方按数据源阶梯装配：V0 curated / V1 usage / V2 usage×winrate）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OffenderInput {
    pub family_id: i64,
    pub pet_name: String,
    /// 防守属性 1~2 个。
    #[serde(default)]
    pub defensive_types: Vec<String>,
    /// 主要攻击属性集（实际会打出的攻击面）。
    #[serde(default)]
    pub attack_types: Vec<String>,
    pub magic_defense: i64,
    pub defense: i64,
    /// 威胁权重 0~1（V2 口径 = 出现概率 × 对位胜率）。
    #[serde(default = "default_threat_weight")]
    pub threat_weight: f64,
}

fn default_threat_weight() -> f64 {
    1.0
}

/// 反制候选摘要（图鉴家族级；装配面同 D4——客户端/工具从自有数据构造）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CounterCandidateInput {
    pub family_id: i64,
    pub pet_name: String,
    /// 全部攻击技能属性集（coverage 维度）。
    #[serde(default)]
    pub attack_skill_types: Vec<String>,
    /// 魔法系攻击属性子集（六维端针对：魔攻端窗口判据）。
    #[serde(default)]
    pub magical_attack_types: Vec<String>,
    /// 物理系攻击属性子集。
    #[serde(default)]
    pub physical_attack_types: Vec<String>,
    /// 防守属性 1~2 个。
    #[serde(default)]
    pub defensive_types: Vec<String>,
    pub magic_attack: i64,
    pub attack: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CounterPickInput {
    #[serde(default)]
    pub members: Vec<MemberInput>,
    #[serde(default)]
    pub offenders: Vec<OffenderInput>,
    #[serde(default)]
    pub candidates: Vec<CounterCandidateInput>,
    /// 已上阵家族排除。
    #[serde(default)]
    pub exclude_family_ids: Vec<i64>,
    /// 输出条数（缺省 5）。
    #[serde(default = "default_top_n")]
    pub top_n: usize,
    /// 威胁数据口径回显（`curated` / `usage` / `usage_x_winrate`）。
    #[serde(default)]
    pub offenders_source: String,
}

fn default_top_n() -> usize {
    5
}

/// 单候选打分细分。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CounterPickOp {
    pub family_id: i64,
    pub pet_name: String,
    /// 加权总分（排序键）。
    pub score: f64,
    pub offensive: f64,
    pub defensive: f64,
    pub stat_side: f64,
    pub coverage: f64,
    /// 克制链人话理由（如「光 克制 恶魔狼(恶)」「幻 抵抗 幻攻击」）。
    pub reasons: Vec<String>,
    /// 该候选可 2x 克制的威胁精灵名。
    pub beats: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CounterPickProposal {
    pub version: u32,
    /// 依据口径（L1-019：威胁清单来源 + 无引擎实证标注）。
    pub basis: String,
    pub offenders_source: String,
    pub candidates: Vec<CounterPickOp>,
}

/// 反制推荐入口（纯函数，阶段一启发式；阶段二引擎验证由工具层编排）。
pub fn suggest_counter_pick(input: &CounterPickInput) -> CounterPickProposal {
    let chart = full_type_chart();
    let offenders: Vec<(usize, &OffenderInput)> = input.offenders.iter().enumerate().collect();
    let _threat_total: f64 = input.offenders.iter().map(|o| o.threat_weight).sum();

    // 六维端窗口：威胁面集体低魔抗（avg_def - avg_mdef 相对差 > 5%）→ 魔攻端；
    // 反之物理端；无显著窗口 → 不计该维。
    let avg_mdef = input.offenders.iter().map(|o| o.magic_defense as f64).sum::<f64>()
        / input.offenders.len().max(1) as f64;
    let avg_def = input.offenders.iter().map(|o| o.defense as f64).sum::<f64>()
        / input.offenders.len().max(1) as f64;
    let span = avg_mdef.max(avg_def).max(1.0);
    let magic_window = (avg_def - avg_mdef) / span > 0.05;
    let physical_window = (avg_mdef - avg_def) / span > 0.05;

    let uncovered = compute_uncovered(&input.members);

    let mut ops: Vec<CounterPickOp> = Vec::new();
    'cand: for cand in &input.candidates {
        if input.exclude_family_ids.contains(&cand.family_id) {
            continue;
        }
        let cand_defs: Vec<ElementType> =
            cand.defensive_types.iter().filter_map(|n| parse_type(n)).collect();
        let all_atks: Vec<ElementType> =
            cand.attack_skill_types.iter().filter_map(|n| parse_type(n)).collect();
        if all_atks.is_empty() {
            continue 'cand;
        }

        let mut offensive = 0.0f64;
        let mut defensive = 0.0f64;
        let mut stat_side = 0.0f64;
        let mut reasons: Vec<String> = Vec::new();
        let mut beats: Vec<String> = Vec::new();
        let mut beaten_weight_magical = 0.0f64;
        let mut beaten_weight_physical = 0.0f64;

        // ① 克热门：候选攻击属性对威胁防守面的最大倍率（>1 部分按威胁权重计入）
        for (_, off) in &offenders {
            let off_defs: Vec<ElementType> =
                off.defensive_types.iter().filter_map(|n| parse_type(n)).collect();
            if off_defs.is_empty() {
                continue;
            }
            let mut best = 1.0f64;
            let mut best_atk = None;
            for &atk in &all_atks {
                let m = chart.multiplier_against(atk, &off_defs);
                if m > best {
                    best = m;
                    best_atk = Some(atk);
                }
            }
            if best > 1.0 {
                offensive += (best - 1.0) * off.threat_weight;
                if let Some(atk) = best_atk {
                    let off_types = off
                        .defensive_types
                        .iter()
                        .filter_map(|n| parse_type(n))
                        .map(type_label)
                        .collect::<Vec<_>>()
                        .join("/");
                    reasons.push(format!("{} 克制 {}({})", type_label(atk), off.pet_name, off_types));
                }
            }
            if best >= 2.0 {
                beats.push(off.pet_name.clone());
                // 端针对备料：该威胁被魔法/物理子集克制（≥2x）
                let mag_beats = cand
                    .magical_attack_types
                    .iter()
                    .filter_map(|n| parse_type(n))
                    .any(|a| chart.multiplier_against(a, &off_defs) >= 2.0);
                let phys_beats = cand
                    .physical_attack_types
                    .iter()
                    .filter_map(|n| parse_type(n))
                    .any(|a| chart.multiplier_against(a, &off_defs) >= 2.0);
                if mag_beats {
                    beaten_weight_magical += off.threat_weight;
                }
                if phys_beats {
                    beaten_weight_physical += off.threat_weight;
                }
            }
        }

        // ② 抗热门：候选防守面 vs 威胁攻击属性（<1 抵抗加分；>1 被克扣分）
        for (_, off) in &offenders {
            let mut reason_hit = false;
            for atk_name in &off.attack_types {
                let Some(atk) = parse_type(atk_name) else { continue };
                if cand_defs.is_empty() {
                    continue;
                }
                let m = chart.multiplier_against(atk, &cand_defs);
                if m < 1.0 {
                    defensive += (1.0 - m) * off.threat_weight;
                    if !reason_hit {
                        reason_hit = true;
                        reasons.push(format!(
                            "{} 抵抗 {}攻击",
                            cand_defs.iter().map(|t| type_label(*t)).collect::<Vec<_>>().join("/"),
                            type_label(atk)
                        ));
                    }
                } else if m > 1.0 {
                    defensive -= (m - 1.0) * off.threat_weight;
                }
            }
        }

        // ③ 六维端针对：窗口端别 × 该端克制威胁的权重 × 端强度（种族值相对 100 的超额，
        //    v1 简化判据——不做威力回归；两端同强（如 115/115）按窗口端取数）
        if magic_window && beaten_weight_magical > 0.0 {
            stat_side += beaten_weight_magical
                * ((cand.magic_attack - 100).max(0) as f64 / 100.0);
            if cand.magic_attack >= 110 {
                reasons.push(format!("魔攻端针对低魔抗（魔攻 {}）", cand.magic_attack));
            }
        } else if physical_window && beaten_weight_physical > 0.0 {
            stat_side += beaten_weight_physical
                * ((cand.attack - 100).max(0) as f64 / 100.0);
            if cand.attack >= 110 {
                reasons.push(format!("物攻端针对低物抗（物攻 {}）", cand.attack));
            }
        }

        // ④ 补打击面（既有语义轻量版：可克未覆盖属性数）
        let mut coverage = 0.0f64;
        for def in &uncovered {
            if all_atks.iter().any(|&atk| chart.effectiveness_of(atk, *def) == TypeEffectiveness::Weak)
            {
                coverage += 1.0;
            }
        }

        let score = W_OFFENSIVE * offensive
            + W_DEFENSIVE * defensive
            + W_STAT_SIDE * stat_side
            + W_COVERAGE * coverage;
        if score <= 0.0 {
            continue 'cand;
        }
        ops.push(CounterPickOp {
            family_id: cand.family_id,
            pet_name: cand.pet_name.clone(),
            score,
            offensive,
            defensive,
            stat_side,
            coverage,
            reasons,
            beats,
        });
    }

    // 排序：总分降序 → 同分按候选序首个（确定性）
    ops.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.family_id.cmp(&b.family_id))
    });
    ops.truncate(input.top_n.max(1));

    CounterPickProposal {
        version: COUNTER_PICK_VERSION,
        basis: format!(
            "阶段一启发式（图鉴口径 + 威胁清单[{}]），无引擎实证——阶段二 Δ 胜率由工具层补",
            if input.offenders_source.is_empty() { "unknown" } else { &input.offenders_source }
        ),
        offenders_source: input.offenders_source.clone(),
        candidates: ops,
    }
}

// ───────────────────────────────────────────────────────────────
// 威胁综合推导 + 伤害实证推荐（ADR-060 v2.0 · 用户 2026-09-24 裁定）
//
// 「综合」= 我方阵容弱点 × 全图鉴池 × 使用率权重（实战数据可用时）——
// 威胁清单随阵容变化，废除「全局固定清单」主位（curated 仅作缺数据时的
// 排序权重补充，见 AD-11）。「对策」= 技能池配装 + 伤害公式实证
//（确1/确2/接N发），纯属性克制推荐不构成对策（AD-12）。
// ───────────────────────────────────────────────────────────────

/// 图鉴池精灵摘要（derive_threats 输入；端侧从图鉴/使用率装配）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ThreatPoolPet {
    pub family_id: i64,
    pub pet_name: String,
    #[serde(default)]
    pub defensive_types: Vec<String>,
    /// 代表攻击属性集（技能池高威力攻击技属性去重；端侧装配）。
    #[serde(default)]
    pub attack_types: Vec<String>,
    pub magic_defense: i64,
    pub defense: i64,
    /// 使用率权重（实战数据可用时 = 归一使用率；缺省 1.0 = 纯克制排序）。
    #[serde(default = "default_threat_weight")]
    pub usage_weight: f64,
}

/// 推导出的威胁精灵（derive_threats 出参；含交叉数据 + 反制消费面）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DerivedThreat {
    pub family_id: i64,
    pub pet_name: String,
    pub defensive_types: Vec<String>,
    pub attack_types: Vec<String>,
    pub magic_defense: i64,
    pub defense: i64,
    /// 该威胁攻击面对我方全队的最大克制倍率（入围门槛 ≥2）。
    pub max_multiplier: f64,
    /// 综合威胁分 =（最大倍率−1）× usage_weight（排序键）。
    pub threat_score: f64,
    /// 它会用来打我方的属性明细（倍率 >1，降序）。
    pub threatens: Vec<ThreatEntryOut>,
    /// 我方全队攻击面可 2x 克它的属性中文标签。
    pub beaten_by_labels: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThreatEntryOut {
    pub type_label: String,
    pub multiplier: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DeriveThreatsInput {
    #[serde(default)]
    pub members: Vec<MemberInput>,
    #[serde(default)]
    pub pool: Vec<ThreatPoolPet>,
    /// 输出条数（缺省 6）。
    #[serde(default = "default_derive_top_n")]
    pub top_n: usize,
}

fn default_derive_top_n() -> usize {
    6
}

/// **阵容感知威胁推导**（AD-11）：对全图鉴池逐只算「它打我方任一成员的最大克制倍率」，
/// ≥2 入围，按（倍率−1）×usage_weight 排序取 Top-N。每套阵容结果不同——
/// 这就是「综合」：弱什么属性，主打该属性的高使用率精灵浮上来。
pub fn derive_threats(input: &DeriveThreatsInput) -> Vec<DerivedThreat> {
    let chart = full_type_chart();
    if input.members.is_empty() || input.pool.is_empty() {
        return Vec::new();
    }
    let member_defs: Vec<Vec<ElementType>> = input
        .members
        .iter()
        .map(|m| m.defensive_types.iter().filter_map(|n| parse_type(n)).collect())
        .collect();
    let member_atks: Vec<Vec<ElementType>> = input
        .members
        .iter()
        .map(|m| m.attack_skill_types.iter().filter_map(|n| parse_type(n)).collect())
        .collect();

    let mut out: Vec<DerivedThreat> = Vec::new();
    for pet in &input.pool {
        let atk_types: Vec<ElementType> =
            pet.attack_types.iter().filter_map(|n| parse_type(n)).collect();
        let def_types: Vec<ElementType> =
            pet.defensive_types.iter().filter_map(|n| parse_type(n)).collect();
        if atk_types.is_empty() || def_types.is_empty() {
            continue;
        }
        // ① 它打我方：每攻击属性对我方任一成员的最大倍率（>1 才算威胁点）
        let mut threatens: Vec<ThreatEntryOut> = Vec::new();
        let mut max_mult = 1.0f64;
        for &atk in &atk_types {
            let mut best = 1.0f64;
            for defs in &member_defs {
                if defs.is_empty() {
                    continue;
                }
                best = best.max(chart.multiplier_against(atk, defs));
            }
            if best > 1.0 {
                max_mult = max_mult.max(best);
                if !threatens.iter().any(|t| t.multiplier == best && t.type_label == type_label(atk)) {
                    threatens.push(ThreatEntryOut { type_label: type_label(atk), multiplier: best });
                }
            }
        }
        if max_mult < 2.0 {
            continue; // 入围门槛：对我方存在 2x 克制路径
        }
        // ② 我方能克它：全队攻击面 2x
        let mut beaten: Vec<String> = Vec::new();
        for atks in &member_atks {
            for &atk in atks {
                if chart.multiplier_against(atk, &def_types) >= 2.0 {
                    let l = type_label(atk);
                    if !beaten.contains(&l) {
                        beaten.push(l);
                    }
                }
            }
        }
        threatens.sort_by(|a, b| b.multiplier.partial_cmp(&a.multiplier).unwrap_or(std::cmp::Ordering::Equal));
        out.push(DerivedThreat {
            family_id: pet.family_id,
            pet_name: pet.pet_name.clone(),
            defensive_types: pet.defensive_types.clone(),
            attack_types: pet.attack_types.clone(),
            magic_defense: pet.magic_defense,
            defense: pet.defense,
            max_multiplier: max_mult,
            threat_score: (max_mult - 1.0) * pet.usage_weight,
            threatens,
            beaten_by_labels: beaten,
        });
    }
    out.sort_by(|a, b| {
        b.threat_score
            .partial_cmp(&a.threat_score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.family_id.cmp(&b.family_id))
    });
    out.truncate(input.top_n.max(1));
    out
}

// ───────────────────────────────────────────────────────────────
// counter_pick_v2：伤害实证推荐（AD-12）
// ───────────────────────────────────────────────────────────────

/// 六维种族值摘要（伤害实证输入；端侧从图鉴装配）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StatsLite {
    pub hp: i64,
    pub attack: i64,
    pub magic_attack: i64,
    pub defense: i64,
    pub magic_defense: i64,
    pub speed: i64,
}

/// 技能摘要（伤害实证输入；威力/属性/分类齐全）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SkillLite {
    pub name: String,
    /// 属性（引擎英文小写）。
    #[serde(default)]
    pub type_name: String,
    /// `physical` / `magical`（其他分类不计攻击面）。
    #[serde(default)]
    pub category: String,
    pub power: i64,
}

/// v2 候选输入（家族级：属性面 + 六维 + 学习面高威力攻击技）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CandidateV2 {
    pub family_id: i64,
    pub pet_name: String,
    #[serde(default)]
    pub defensive_types: Vec<String>,
    pub stats: StatsLite,
    /// 学习面高威力攻击技（端侧取 Top-N 威力降序）。
    #[serde(default)]
    pub attack_skills: Vec<SkillLite>,
}

/// v2 威胁输入（derive_threats 产物 + 六维 + 代表技能 + 可选假设配装）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ThreatV2 {
    pub family_id: i64,
    pub pet_name: String,
    #[serde(default)]
    pub defensive_types: Vec<String>,
    pub stats: StatsLite,
    /// 代表攻击技（威胁实际会打的技能，端侧按 live > 使用率参考 > 图鉴威力阶梯装配）。
    #[serde(default)]
    pub attack_skills: Vec<SkillLite>,
    /// 假设配装·性格升维（ADR-093 二批，2026-10-10 用户拍板）：引擎维键
    /// hp/attack/magic_attack/defense/magic_defense/speed。对方侧实证按「常见配装」
    /// 计算（参考档 wiki 众数性格/天分），缺省 = 无性格修正。
    #[serde(default)]
    pub nature_up: Option<String>,
    /// 假设配装·性格降维（与 nature_up 成对；缺省 = 无性格修正）。
    #[serde(default)]
    pub nature_down: Option<String>,
    /// 假设配装·天分加点三维（各 IV 60、其余 0，与 template_resolver「3 项 60」
    /// 口径同构）。空 = 个体 0（中性保守基准）。
    #[serde(default)]
    pub talent_stats: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CounterPickV2Input {
    #[serde(default)]
    pub members: Vec<MemberInput>,
    #[serde(default)]
    pub threats: Vec<ThreatV2>,
    #[serde(default)]
    pub candidates: Vec<CandidateV2>,
    #[serde(default)]
    pub exclude_family_ids: Vec<i64>,
    /// 输出条数（缺省 1——用户裁定：只推荐一只）。
    #[serde(default = "default_v2_top_n")]
    pub top_n: usize,
}

fn default_v2_top_n() -> usize {
    1
}

/// 单对（候选 × 威胁）伤害实证明细。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuelEvidence {
    pub threat: String,
    /// 我方选用技能与期望伤害（60 级 / 个体0 保守基准）。
    pub our_skill: String,
    pub our_damage: i64,
    /// 对方 HP 与击杀判定：1=确1 2=确2 0=两发内不确。
    pub their_hp: i64,
    pub kills_in: i32,
    /// 对方最优技能与对我期望伤害、我能接的发数（0=被一发带走）。
    pub their_skill: String,
    pub their_damage: i64,
    pub our_hp: i64,
    pub survives_hits: i32,
}

/// v2 推荐结果（单条 = 一只精灵 + 配装 + 实证 + 理由）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CounterPickV2Op {
    pub family_id: i64,
    pub pet_name: String,
    /// 实证排序分。
    pub score: f64,
    /// 威胁感知配装（技能名 ≤4）。
    pub skills: Vec<String>,
    /// 物魔方向（端侧据此配性格/个体/血脉）。
    pub direction: String,
    /// 逐威胁实证明细。
    pub evidence: Vec<DuelEvidence>,
    /// 人话理由（克制链 + 确N + 接N发）。
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CounterPickV2Proposal {
    pub version: u32,
    pub basis: String,
    pub candidates: Vec<CounterPickV2Op>,
}

/// 中性保守基准（60 级 PVP 口径、IV 0、无性格修正）——基准下成立的实证，
/// 实际配置后只会更好；伤害经 damage_core 权威公式（L1-018 单一真相源）。
pub fn stats_at_60(base: &StatsLite) -> damage_core::PetStats {
    let iv = damage_core::IndividualValues::new(0, 0, 0, 0, 0, 0);
    let nature = damage_core::NatureModifier::neutral();
    damage_core::calculate_pet_stats(
        &damage_core::PetBaseStats::new(
            base.hp as i32,
            base.attack as i32,
            base.magic_attack as i32,
            base.defense as i32,
            base.magic_defense as i32,
            base.speed as i32,
        ),
        &iv,
        &nature,
        damage_core::RoundingMode::Normal,
    )
}

/// 引擎维键（snake_case，与 StatsLite 同名）→ StatType；未知键返回 None（保守处理）。
pub fn stat_type_from_key(key: &str) -> Option<damage_core::StatType> {
    use damage_core::StatType;
    match key {
        "hp" => Some(StatType::Hp),
        "attack" => Some(StatType::Attack),
        "magic_attack" => Some(StatType::MagicAttack),
        "defense" => Some(StatType::Defense),
        "magic_defense" => Some(StatType::MagicDefense),
        "speed" => Some(StatType::Speed),
        _ => None,
    }
}

/// 对方侧实证基准（ADR-093 二批，2026-10-10 用户拍板）：威胁带假设配装
/// （nature_up/down + talent_stats，参考档 = wiki 众数性格/天分）时按「常见配装」
/// 计算——实证语义从「下限保证」变为「常见对局」，口径戳随行；未带配装
/// （live 档或无参考数据）回退中性保守基准（IV 0 / 无性格）。
pub fn threat_stats(base: &StatsLite, build: &ThreatV2) -> damage_core::PetStats {
    let has_build = build.nature_up.is_some()
        || build.nature_down.is_some()
        || !build.talent_stats.is_empty();
    if !has_build {
        return stats_at_60(base);
    }
    let mut iv = damage_core::IndividualValues::new(0, 0, 0, 0, 0, 0);
    for key in &build.talent_stats {
        match stat_type_from_key(key) {
            Some(damage_core::StatType::Hp) => iv.hp = 60,
            Some(damage_core::StatType::Attack) => iv.attack = 60,
            Some(damage_core::StatType::MagicAttack) => iv.magic_attack = 60,
            Some(damage_core::StatType::Defense) => iv.defense = 60,
            Some(damage_core::StatType::MagicDefense) => iv.magic_defense = 60,
            Some(damage_core::StatType::Speed) => iv.speed = 60,
            None => {}
        }
    }
    let nature = damage_core::NatureModifier::new(
        build.nature_up.as_deref().and_then(stat_type_from_key),
        build.nature_down.as_deref().and_then(stat_type_from_key),
    );
    damage_core::calculate_pet_stats(
        &damage_core::PetBaseStats::new(
            base.hp as i32,
            base.attack as i32,
            base.magic_attack as i32,
            base.defense as i32,
            base.magic_defense as i32,
            base.speed as i32,
        ),
        &iv,
        &nature,
        damage_core::RoundingMode::Normal,
    )
}

/// 一发期望伤害（本系 1.25 / 克制倍率 / 60 级 / 其余基准）。
pub fn duel_damage(
    attacker: &damage_core::PetStats,
    attacker_types: &[ElementType],
    skill: &SkillLite,
    defender: &damage_core::PetStats,
    defender_defs: &[ElementType],
) -> i32 {
    let chart = full_type_chart();
    let Some(skill_type) = parse_type(&skill.type_name) else {
        return 0;
    };
    let category = if skill.category == "physical" {
        damage_core::SkillCategory::Physical
    } else {
        damage_core::SkillCategory::Magical
    };
    let ctx = damage_core::BattleContext {
        type_modifier: if defender_defs.is_empty() {
            1.0
        } else {
            chart.multiplier_against(skill_type, defender_defs)
        },
        same_type_modifier: if attacker_types.contains(&skill_type) { 1.25 } else { 1.0 },
        ..Default::default()
    };
    let s = damage_core::Skill::new(&skill.name, skill.power as i32, category);
    damage_core::calculate_damage(attacker, defender, &s, &ctx).damage
}

/// 威胁感知配装：每克制威胁的属性取一最高威力技（同属性去重，≤4），余位补纯威力。
/// 魔攻窗口（威胁面集体低魔抗）优先魔法系——与 CLI suggest 同语义，单实现收敛于此。
pub fn threat_aware_skills_v2(
    skills: &[SkillLite],
    threat_defs: &[Vec<ElementType>],
    magic_window: bool,
) -> Vec<String> {
    let chart = full_type_chart();
    let beats = |s: &SkillLite| -> bool {
        parse_type(&s.type_name)
            .map(|t| threat_defs.iter().any(|d| !d.is_empty() && chart.multiplier_against(t, d) >= 2.0))
            .unwrap_or(false)
    };
    let mut beating: Vec<&SkillLite> = skills.iter().filter(|s| beats(s) && s.power > 0).collect();
    let rank = |s: &SkillLite| (s.category == "magical") as u8;
    beating.sort_by(|a, b| {
        (if magic_window { rank(b).cmp(&rank(a)) } else { std::cmp::Ordering::Equal })
            .then(b.power.cmp(&a.power))
            .then(a.name.cmp(&b.name))
    });
    let mut chosen: Vec<String> = Vec::new();
    let mut used_types: Vec<&str> = Vec::new();
    for s in beating {
        if chosen.len() >= 4 {
            break;
        }
        if used_types.contains(&s.type_name.as_str()) {
            continue;
        }
        used_types.push(&s.type_name);
        chosen.push(s.name.clone());
    }
    let mut rest: Vec<&SkillLite> = skills.iter().filter(|s| s.power > 0).collect();
    rest.sort_by(|a, b| b.power.cmp(&a.power).then(a.name.cmp(&b.name)));
    for s in rest {
        if chosen.len() >= 4 {
            break;
        }
        if !chosen.contains(&s.name) && !used_types.contains(&s.type_name.as_str()) {
            used_types.push(&s.type_name);
            chosen.push(s.name.clone());
        }
    }
    chosen
}

/// **伤害实证反制推荐**（AD-12）：初筛（四维启发）→ 威胁感知配装 → 双向伤害实证
/// （确1/确2/接N发，damage_core 权威公式）→ 实证分排序 → Top-N（缺省 1 只）。
/// 输出含逐威胁明细与人话理由；性格/个体/血脉由端侧按 direction 配置。
pub fn suggest_counter_pick_v2(input: &CounterPickV2Input) -> CounterPickV2Proposal {
    let top_n = input.top_n.max(1);

    // ── 初筛：复用 v1 四维打分（克制启发缩小到 Top-12）──
    let offenders: Vec<OffenderInput> = input
        .threats
        .iter()
        .map(|t| {
            let mut atk = t.defensive_types.clone();
            atk.extend(t.attack_skills.iter().map(|s| s.type_name.clone()));
            OffenderInput {
                family_id: t.family_id,
                pet_name: t.pet_name.clone(),
                defensive_types: t.defensive_types.clone(),
                attack_types: atk,
                magic_defense: t.stats.magic_defense,
                defense: t.stats.defense,
                threat_weight: 1.0,
            }
        })
        .collect();
    let shortlist: Vec<&CandidateV2> = input
        .candidates
        .iter()
        .filter(|c| !input.exclude_family_ids.contains(&c.family_id) && !c.attack_skills.is_empty())
        .collect();
    let v1_candidates: Vec<CounterCandidateInput> = shortlist
        .iter()
        .map(|c| {
            let types: Vec<String> = c
                .attack_skills
                .iter()
                .filter(|s| s.category == "physical" || s.category == "magical")
                .map(|s| s.type_name.clone())
                .collect();
            CounterCandidateInput {
                family_id: c.family_id,
                pet_name: c.pet_name.clone(),
                magical_attack_types: c
                    .attack_skills
                    .iter()
                    .filter(|s| s.category == "magical")
                    .map(|s| s.type_name.clone())
                    .collect(),
                physical_attack_types: c
                    .attack_skills
                    .iter()
                    .filter(|s| s.category == "physical")
                    .map(|s| s.type_name.clone())
                    .collect(),
                attack_skill_types: types,
                defensive_types: c.defensive_types.clone(),
                magic_attack: c.stats.magic_attack,
                attack: c.stats.attack,
            }
        })
        .collect();
    let short_ids: std::collections::HashSet<i64> = shortlist.iter().map(|c| c.family_id).collect();
    let stage1 = suggest_counter_pick(&CounterPickInput {
        members: input.members.clone(),
        offenders: offenders.clone(),
        candidates: v1_candidates,
        exclude_family_ids: Vec::new(),
        top_n: 12,
        offenders_source: "derived".to_string(),
    });
    // 初筛失败的候选也保留（实证可能翻盘）——合并：初筛 Top-12 + 其余按图鉴序，实证全部
    let mut ordered: Vec<&CandidateV2> = Vec::new();
    for op in &stage1.candidates {
        if let Some(c) = shortlist.iter().find(|c| c.family_id == op.family_id) {
            ordered.push(c);
        }
    }
    for c in &shortlist {
        if !ordered.iter().any(|o| o.family_id == c.family_id) {
            ordered.push(c);
        }
    }
    let _ = short_ids;

    // ── 威胁面预计算 ──
    let threat_defs: Vec<Vec<ElementType>> = input
        .threats
        .iter()
        .map(|t| t.defensive_types.iter().filter_map(|n| parse_type(n)).collect())
        .collect();
    let threat_stats: Vec<damage_core::PetStats> =
        input.threats.iter().map(|t| threat_stats(&t.stats, t)).collect();
    let avg_mdef = input.threats.iter().map(|t| t.stats.magic_defense as f64).sum::<f64>()
        / input.threats.len().max(1) as f64;
    let avg_def = input.threats.iter().map(|t| t.stats.defense as f64).sum::<f64>()
        / input.threats.len().max(1) as f64;
    let span = avg_mdef.max(avg_def).max(1.0);
    let magic_window = (avg_def - avg_mdef) / span > 0.05;

    // ── 逐候选实证（上限 24 只防计算爆炸；初筛序保证优先）──
    let mut results: Vec<CounterPickV2Op> = Vec::new();
    'cand: for cand in ordered.iter().take(24) {
        let cand_defs: Vec<ElementType> =
            cand.defensive_types.iter().filter_map(|n| parse_type(n)).collect();
        let cand_types: Vec<ElementType> = cand_defs.clone();
        let cand_stats = stats_at_60(&cand.stats);
        let loadout = threat_aware_skills_v2(&cand.attack_skills, &threat_defs, magic_window);
        if loadout.is_empty() {
            continue 'cand;
        }
        let loadout_skills: Vec<&SkillLite> = loadout
            .iter()
            .filter_map(|n| cand.attack_skills.iter().find(|s| &s.name == n))
            .collect();

        let mut evidence: Vec<DuelEvidence> = Vec::new();
        let mut kills1 = 0i32;
        let mut kills2 = 0i32;
        let mut tanked = 0i32;
        let mut reasons: Vec<String> = Vec::new();
        let mut magical_count = 0usize;

        for (ti, threat) in input.threats.iter().enumerate() {
            // 我方最优技：配装中对威胁倍率最高（同倍率取威力大）
            let mut best_our: Option<(&SkillLite, i32)> = None;
            for s in &loadout_skills {
                let d = duel_damage(&cand_stats, &cand_types, s, &threat_stats[ti], &threat_defs[ti]);
                // 以期望伤害为选择准绳（克制与威力已折算进伤害，无需单独比较倍率）
                let better = match best_our {
                    None => true,
                    Some((_, prev_d)) => d > prev_d,
                };
                if better {
                    best_our = Some((s, d));
                }
            }
            let Some((our_skill, our_damage)) = best_our else { continue };
            if our_skill.category == "magical" {
                magical_count += 1;
            }
            let their_hp = threat_stats[ti].hp;
            let kills_in = if our_damage >= their_hp {
                1
            } else if our_damage * 2 >= their_hp {
                2
            } else {
                0
            };
            if kills_in == 1 {
                kills1 += 1;
                reasons.push(format!(
                    "对{threat}确1（{skill} 期望{dmg} ≥ HP{hp}）",
                    threat = threat.pet_name,
                    skill = our_skill.name,
                    dmg = our_damage,
                    hp = their_hp,
                ));
            } else if kills_in == 2 {
                kills2 += 1;
                reasons.push(format!(
                    "对{threat}确2（{skill} 期望{dmg}，两发 ≥ HP{hp}）",
                    threat = threat.pet_name,
                    skill = our_skill.name,
                    dmg = our_damage,
                    hp = their_hp,
                ));
            }

            // 反向：威胁最优技打我（对候选防守面倍率最高的技能）
            let mut best_their: Option<(&SkillLite, i32)> = None;
            for s in &threat.attack_skills {
                if s.power <= 0 {
                    continue;
                }
                let d = duel_damage(&threat_stats[ti], &threat_defs[ti], s, &cand_stats, &cand_defs);
                let better = match best_their {
                    None => true,
                    Some((_, prev)) => d > prev,
                };
                if better {
                    best_their = Some((s, d));
                }
            }
            let (their_skill, their_damage) =
                best_their.map(|(s, d)| (s.name.clone(), d)).unwrap_or_else(|| ("-".into(), 0));
            let our_hp = cand_stats.hp;
            let survives = if their_damage <= 0 {
                99
            } else {
                (our_hp / their_damage).max(0)
            };
            if survives >= 2 {
                tanked += 1;
                reasons.push(format!(
                    "能接{threat}·{skill} {n}发（HP{hp} / 单发{dmg}）",
                    threat = threat.pet_name,
                    skill = their_skill,
                    n = survives.min(9),
                    hp = our_hp,
                    dmg = their_damage,
                ));
            }

            evidence.push(DuelEvidence {
                threat: threat.pet_name.clone(),
                our_skill: our_skill.name.clone(),
                our_damage: our_damage as i64,
                their_hp: their_hp as i64,
                kills_in,
                their_skill,
                their_damage: their_damage as i64,
                our_hp: our_hp as i64,
                survives_hits: survives.min(99),
            });
        }

        // 实证分：确1×3 + 确2×2 + 接得住(≥2发)×2（启发分已在初筛排序中体现）
        let score = 3.0 * kills1 as f64 + 2.0 * kills2 as f64 + 2.0 * tanked as f64;
        if score <= 0.0 && reasons.is_empty() {
            continue 'cand;
        }
        let direction = if magical_count * 2 >= loadout_skills.len() { "magical" } else { "physical" };
        results.push(CounterPickV2Op {
            family_id: cand.family_id,
            pet_name: cand.pet_name.clone(),
            score,
            skills: loadout,
            direction: direction.to_string(),
            evidence,
            reasons,
        });
    }

    results.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.family_id.cmp(&b.family_id))
    });
    results.truncate(top_n);

    CounterPickV2Proposal {
        version: 2,
        basis: "伤害实证（damage_core 权威公式·60 级·保守基准）+ 技能池配装；启发式初筛仅排序不构成依据".to_string(),
        candidates: results,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造输入的便捷函数。
    fn input(
        members: Vec<MemberInput>,
        candidates: Vec<CandidateInput>,
        intent: EditIntent,
    ) -> AdvisorInput {
        AdvisorInput {
            members,
            candidates,
            exclude_family_ids: Vec::new(),
            rotate_family_ids: Vec::new(),
            intent,
        }
    }

    /// 全覆盖队伍 → uncovered 空 → 空 ops + 明确原因（禁止空建议冒充提案）。
    #[test]
    fn full_coverage_yields_no_ops_with_reason() {
        // 攻击 18 属性 → 防守面全覆盖
        let atk: Vec<String> = ALL_TYPES.iter().map(|et| format!("{et:?}").to_lowercase()).collect();
        let member = MemberInput {
            defensive_types: vec!["fire".into()],
            attack_skill_types: atk,
        };
        let p = suggest_edit(&input(vec![member], vec![], EditIntent::FillEmptySlot));
        assert!(p.ops.is_empty());
        assert!(p.uncovered.is_empty());
        assert!(p.basis.contains("已全覆盖"));
    }

    /// 候选克制未覆盖属性 → set_slot_pet 提案 + 中文依据；同分取首个。
    #[test]
    fn candidate_score_picks_best_with_reason() {
        // 空队 → 全部未覆盖；候选 A 用火系（可克草/冰/虫/机械……按引擎表），候选 B 同为火系
        let fire_cand = |id| CandidateInput {
            family_id: id,
            attack_skill_types: vec!["fire".into()],
        };
        let p = suggest_edit(&input(vec![], vec![fire_cand(1), fire_cand(2)], EditIntent::FillEmptySlot));
        assert_eq!(p.ops.len(), 1);
        assert_eq!(p.ops[0].family_id, 1, "同分取候选序首个");
        assert!(p.ops[0].score >= 1);
        assert!(p.ops[0].reason.contains("补打击面"));
        assert!(!p.ops[0].super_effective.is_empty());
    }

    /// 超集打分：攻击属性更多的候选得分更高。
    #[test]
    fn richer_candidate_outscores() {
        let narrow = CandidateInput { family_id: 1, attack_skill_types: vec!["fire".into()] };
        let wide = CandidateInput {
            family_id: 2,
            attack_skill_types: vec!["fire".into(), "water".into(), "electric".into()],
        };
        let p = suggest_edit(&input(vec![], vec![narrow, wide], EditIntent::FillEmptySlot));
        assert_eq!(p.ops[0].family_id, 2);
        assert!(p.ops[0].score > 1);
    }

    /// exclude / rotate 排除生效。
    #[test]
    fn exclusions_are_respected() {
        let cands = vec![
            CandidateInput { family_id: 1, attack_skill_types: vec!["fire".into()] },
            CandidateInput { family_id: 2, attack_skill_types: vec!["water".into()] },
        ];
        let mut inp = input(vec![], cands, EditIntent::FillEmptySlot);
        inp.exclude_family_ids = vec![1];
        let p = suggest_edit(&inp);
        assert_eq!(p.ops[0].family_id, 2, "已上阵家族被排除");

        let mut inp2 = input(
            vec![],
            vec![
                CandidateInput { family_id: 1, attack_skill_types: vec!["fire".into()] },
                CandidateInput { family_id: 2, attack_skill_types: vec!["water".into()] },
            ],
            EditIntent::FillEmptySlot,
        );
        inp2.rotate_family_ids = vec![2];
        let p2 = suggest_edit(&inp2);
        assert_eq!(p2.ops[0].family_id, 1, "「换一个」排除生效");
    }

    /// optimize_vs_type：目标属性未被覆盖时强制计入必克集合（哪怕全队已覆盖其余全部）。
    #[test]
    fn optimize_vs_type_forces_target_into_uncovered() {
        // 全覆盖成员（同 full_coverage 用例）→ 普通 fill 无 uncovered
        let atk: Vec<String> = ALL_TYPES.iter().map(|et| format!("{et:?}").to_lowercase()).collect();
        let member = MemberInput { defensive_types: vec!["fire".into()], attack_skill_types: atk.clone() };
        let base = suggest_edit(&input(vec![member.clone()], vec![], EditIntent::FillEmptySlot));
        assert!(base.ops.is_empty(), "前置：全队已全覆盖");

        // 针对草优化：草被火克（已覆盖）→ 不重复计入 → 仍无 ops
        let p1 = suggest_edit(&input(
            vec![member.clone()],
            vec![CandidateInput { family_id: 1, attack_skill_types: vec!["fire".into()] }],
            EditIntent::OptimizeVsType { target_type: "grass".into() },
        ));
        // 草已被覆盖（火攻击覆盖了草防守面）→ covered，不计入
        let _ = p1;

        // 针对「虫」且成员攻击不含虫系覆盖 → 强制计入 → 有可克候选时出提案
        // 构造：成员攻击只有火系（覆盖不含全部），候选为火系
        let member2 = MemberInput { defensive_types: vec!["fire".into()], attack_skill_types: vec!["fire".into()] };
        let p2 = suggest_edit(&input(
            vec![member2],
            vec![CandidateInput { family_id: 9, attack_skill_types: vec!["fire".into()] }],
            EditIntent::OptimizeVsType { target_type: "bug".into() },
        ));
        assert_eq!(p2.intent, "optimize_vs_type");
        assert!(p2.uncovered.iter().any(|u| u == "虫"), "虫应出现在未覆盖集: {:?}", p2.uncovered);
        if let Some(op) = p2.ops.first() {
            assert!(op.super_effective.iter().any(|s| s == "虫"), "必克属性应在提案依据中");
        }
    }

    /// 无效属性名容忍（脏值忽略不 panic）；空候选池 → 空 ops。
    #[test]
    fn dirty_inputs_degrade_gracefully() {
        let p = suggest_edit(&input(
            vec![MemberInput {
                defensive_types: vec!["not_a_type".into()],
                attack_skill_types: vec!["nope".into()],
            }],
            vec![CandidateInput { family_id: 1, attack_skill_types: vec!["garbage".into()] }],
            EditIntent::FillEmptySlot,
        ));
        assert!(p.ops.is_empty());
        assert_eq!(p.version, PROPOSAL_VERSION);
        assert!(p.basis.contains("无对局统计依据"), "basis 口径固定标注（L1-019）");
    }

    /// serde 往返（FFI JSON 契约与 WASM serde 共用的序列化形态）。
    #[test]
    fn serde_roundtrip() {
        let inp = r#"{"members":[{"defensive_types":["fire"],"attack_skill_types":["fire"]}],
            "candidates":[{"family_id":7,"attack_skill_types":["water"]}],
            "exclude_family_ids":[],"rotate_family_ids":[],
            "intent":{"kind":"optimize_vs_type","target_type":"fire"}}"#;
        let parsed: AdvisorInput = serde_json::from_str(inp).expect("JSON 应解析");
        assert_eq!(parsed.intent, EditIntent::OptimizeVsType { target_type: "fire".into() });
        let p = suggest_edit(&parsed);
        let out = serde_json::to_string(&p).expect("提案应可序列化");
        assert!(out.contains("set_slot_pet") || out.contains("\"ops\":[]"));
    }
}

#[cfg(test)]
mod counter_pick_tests {
    use super::*;

    /// C-4 语义纯函数版：热门威胁（恶/幽灵/幻防守面 + 低魔抗）→ 光系魔攻候选应胜出。
    #[test]
    fn light_magical_attacker_beats_dark_offenders() {
        let offenders = vec![
            OffenderInput {
                family_id: 1,
                pet_name: "恶魔狼".into(),
                defensive_types: vec!["dark".into()],
                attack_types: vec!["dark".into()],
                magic_defense: 63,
                defense: 91,
                threat_weight: 1.0,
            },
            OffenderInput {
                family_id: 2,
                pet_name: "银月狼王".into(),
                defensive_types: vec!["ghost".into(), "phantom".into()],
                attack_types: vec!["ghost".into(), "phantom".into()],
                magic_defense: 98,
                defense: 128,
                threat_weight: 1.0,
            },
        ];
        // 候选 A：光系魔法攻击（魔攻高）——用户推导链（光克恶/幽灵）
        let light_cand = CounterCandidateInput {
            family_id: 10,
            pet_name: "光魔法手".into(),
            attack_skill_types: vec!["light".into()],
            magical_attack_types: vec!["light".into()],
            physical_attack_types: vec![],
            defensive_types: vec!["normal".into(), "phantom".into()],
            magic_attack: 150,
            attack: 80,
        };
        // 候选 B：无克制关系的普通系（对照组）
        let neutral_cand = CounterCandidateInput {
            family_id: 11,
            pet_name: "路人".into(),
            attack_skill_types: vec!["normal".into()],
            magical_attack_types: vec!["normal".into()],
            physical_attack_types: vec![],
            defensive_types: vec!["normal".into()],
            magic_attack: 150,
            attack: 80,
        };
        let input = CounterPickInput {
            members: vec![],
            offenders,
            candidates: vec![light_cand, neutral_cand],
            exclude_family_ids: vec![],
            top_n: 5,
            offenders_source: "curated".into(),
        };
        let p = suggest_counter_pick(&input);
        assert!(!p.candidates.is_empty());
        assert_eq!(p.candidates[0].pet_name, "光魔法手", "光系魔攻候选应居首");
        let top = &p.candidates[0];
        assert!(top.offensive > 0.0, "克热门主轴得分");
        assert!(top.stat_side > 0.0, "低魔抗窗口应激活魔攻端针对");
        assert!(top.beats.contains(&"恶魔狼".to_string()));
        assert!(
            top.reasons.iter().any(|r| r.contains("克制")),
            "理由须含克制链: {:?}",
            top.reasons
        );
        // 对照组：即便经 coverage 维度入榜（本游克制表普系或克某属性），
        // 克热门主轴分必须为 0 且总分低于光系候选
        if let Some(neutral) = p.candidates.iter().find(|c| c.pet_name == "路人") {
            assert_eq!(neutral.offensive, 0.0, "无克制关系的候选不得有克热门分");
            assert!(neutral.score < top.score, "对照组总分必须更低");
        }
    }

    /// 抗热门维度：幻防守抵抗幻攻击加分；被克扣分。
    #[test]
    fn defensive_resist_and_weakness() {
        let offenders = vec![OffenderInput {
            family_id: 1,
            pet_name: "布灵布灵".into(),
            defensive_types: vec!["phantom".into()],
            attack_types: vec!["phantom".into(), "light".into()],
            magic_defense: 96,
            defense: 123,
            threat_weight: 1.0,
        }];
        // 均衡候选（魔物同值，克制幻防守）+ 幻防守（抗幻攻击）
        let resist_cand = CounterCandidateInput {
            family_id: 20,
            pet_name: "幻抗手".into(),
            attack_skill_types: vec!["light".into()], // 光打幻为普通（光克幽/恶，不克幻；CORR-BATTLE-070）
            magical_attack_types: vec!["light".into()],
            physical_attack_types: vec![],
            defensive_types: vec!["phantom".into()], // 幻抗幻
            magic_attack: 110,
            attack: 110,
        };
        let weak_cand = CounterCandidateInput {
            family_id: 21,
            pet_name: "被克手".into(),
            attack_skill_types: vec!["light".into()],
            magical_attack_types: vec!["light".into()],
            physical_attack_types: vec![],
            defensive_types: vec!["ghost".into()], // 假设 ghost 被光/幻类攻击克（按引擎表实际语义断言）
            magic_attack: 110,
            attack: 110,
        };
        let p = suggest_counter_pick(&CounterPickInput {
            members: vec![],
            offenders: offenders.clone(),
            candidates: vec![resist_cand.clone(), weak_cand],
            exclude_family_ids: vec![],
            top_n: 5,
            offenders_source: "curated".into(),
        });
        let resist = p.candidates.iter().find(|c| c.pet_name == "幻抗手").unwrap();
        // 幻防守对幻攻击抵抗 ⇒ defensive > 0 且理由含「抵抗」
        assert!(resist.defensive > 0.0);
        assert!(resist.reasons.iter().any(|r| r.contains("抵抗")));
        // 同克制面下，抗性面优于被克面（若被克手在榜，其 defensive 必更低）
        if let Some(weak) = p.candidates.iter().find(|c| c.pet_name == "被克手") {
            assert!(resist.defensive > weak.defensive);
        }
    }

    /// 排除已上阵家族 + 确定性排序（同分按 family_id 升序稳定）。
    #[test]
    fn exclusion_and_determinism() {
        let offenders = vec![OffenderInput {
            family_id: 1,
            pet_name: "恶魔狼".into(),
            defensive_types: vec!["dark".into()],
            attack_types: vec!["dark".into()],
            magic_defense: 63,
            defense: 91,
            threat_weight: 1.0,
        }];
        let cand = |id: i64, name: &str| CounterCandidateInput {
            family_id: id,
            pet_name: name.into(),
            attack_skill_types: vec!["light".into()],
            magical_attack_types: vec!["light".into()],
            physical_attack_types: vec![],
            defensive_types: vec!["light".into()],
            magic_attack: 120,
            attack: 100,
        };
        let base = CounterPickInput {
            members: vec![],
            offenders,
            candidates: vec![cand(5, "甲"), cand(3, "乙"), cand(7, "丙")],
            exclude_family_ids: vec![3],
            top_n: 2,
            offenders_source: "curated".into(),
        };
        let p1 = suggest_counter_pick(&base);
        let p2 = suggest_counter_pick(&base);
        assert_eq!(p1.candidates, p2.candidates, "纯函数须确定性");
        assert!(p1.candidates.iter().all(|c| c.family_id != 3), "排除生效");
        assert_eq!(p1.candidates.len(), 2, "top_n 截断");
    }
}

#[cfg(test)]
mod v2_tests {
    use super::*;

    fn member(defs: &[&str], atks: &[&str]) -> MemberInput {
        MemberInput {
            defensive_types: defs.iter().map(|s| s.to_string()).collect(),
            attack_skill_types: atks.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn skill(name: &str, ty: &str, cat: &str, power: i64) -> SkillLite {
        SkillLite { name: name.into(), type_name: ty.into(), category: cat.into(), power }
    }

    /// derive_threats：阵容感知——弱火阵容 ⇒ 火系攻击者浮上来；无克制路径者不入围。
    #[test]
    fn derive_threats_is_team_aware() {
        // 我方：草系×2（弱火），攻击面含水（可克火防守面）
        let members = vec![member(&["grass"], &["water"]), member(&["grass", "poison"], &["water"])];
        let pool = vec![
            ThreatPoolPet {
                family_id: 1, pet_name: "火焰输出手".into(),
                defensive_types: vec!["fire".into()], attack_types: vec!["fire".into()],
                magic_defense: 80, defense: 100, usage_weight: 1.0,
            },
            ThreatPoolPet {
                family_id: 2, pet_name: "无关路人".into(),
                defensive_types: vec!["water".into()], attack_types: vec!["water".into()],
                magic_defense: 80, defense: 100, usage_weight: 1.0,
            },
        ];
        let out = derive_threats(&DeriveThreatsInput { members, pool, top_n: 6 });
        assert_eq!(out.len(), 1, "只有火系攻击者入围（水攻草=0.5 不威胁）");
        assert_eq!(out[0].pet_name, "火焰输出手");
        assert!(out[0].max_multiplier >= 2.0, "火打草 2x");
        assert!(out[0].beaten_by_labels.contains(&"水".to_string()), "我方水攻可克它");
    }

    /// 同一个池换弱水阵容 ⇒ 入围者随阵容变化（非固定清单）。
    #[test]
    fn derive_threats_changes_with_team() {
        let pool = vec![
            ThreatPoolPet {
                family_id: 1, pet_name: "火焰输出手".into(),
                defensive_types: vec!["fire".into()], attack_types: vec!["fire".into()],
                magic_defense: 80, defense: 100, usage_weight: 1.0,
            },
            ThreatPoolPet {
                family_id: 3, pet_name: "雷暴手".into(),
                defensive_types: vec!["electric".into()], attack_types: vec!["electric".into()],
                magic_defense: 80, defense: 100, usage_weight: 1.0,
            },
        ];
        // 弱火阵容 → 火焰输出手入围
        let a = derive_threats(&DeriveThreatsInput {
            members: vec![member(&["grass"], &["water"])], pool: pool.clone(), top_n: 6,
        });
        // 弱电阵容（水系防守）→ 雷暴手入围、火焰输出手不入围
        let b = derive_threats(&DeriveThreatsInput {
            members: vec![member(&["water"], &["grass"])], pool, top_n: 6,
        });
        assert!(a.iter().any(|t| t.pet_name == "火焰输出手") && !a.iter().any(|t| t.pet_name == "雷暴手"));
        assert!(b.iter().any(|t| t.pet_name == "雷暴手") && !b.iter().any(|t| t.pet_name == "火焰输出手"), "随阵容变化");
    }

    /// counter_pick_v2：伤害实证——克制大威力技 ⇒ 确1/确2判定 + 配装选克制技。
    #[test]
    fn v2_evidence_kills_and_loadout() {
        // 威胁：恶系（低 HP 种族），物理攻击手
        let threats = vec![ThreatV2 {
            family_id: 1, pet_name: "低血恶犬".into(),
            defensive_types: vec!["dark".into()],
            stats: StatsLite { hp: 60, attack: 120, magic_attack: 10, defense: 60, magic_defense: 40, speed: 100 },
            attack_skills: vec![skill("撕咬", "dark", "physical", 80)],
            ..Default::default()
        }];
        // 候选 A：光系魔攻手（对恶 2x）
        let cand_light = CandidateV2 {
            family_id: 10, pet_name: "光魔法手".into(),
            defensive_types: vec!["light".into()],
            stats: StatsLite { hp: 90, attack: 60, magic_attack: 140, defense: 70, magic_defense: 110, speed: 90 },
            attack_skills: vec![skill("天光", "light", "magical", 95), skill("彗星", "normal", "magical", 150)],
        };
        // 候选 B：低威力工具人
        let cand_weak = CandidateV2 {
            family_id: 11, pet_name: "低威力".into(),
            defensive_types: vec!["normal".into()],
            stats: StatsLite { hp: 200, attack: 40, magic_attack: 40, defense: 200, magic_defense: 200, speed: 10 },
            attack_skills: vec![skill("轻拍", "normal", "physical", 20)],
        };
        let members = vec![member(&["grass"], &["light"])];
        let out = suggest_counter_pick_v2(&CounterPickV2Input {
            members, threats, candidates: vec![cand_light, cand_weak],
            exclude_family_ids: vec![], top_n: 1,
        });
        assert!(!out.candidates.is_empty());
        assert_eq!(out.candidates[0].pet_name, "光魔法手");
        let ev = &out.candidates[0].evidence[0];
        assert!(ev.kills_in > 0, "2x 光系大威力技对低血恶犬应确1或确2（实际 kills_in={}）", ev.kills_in);
        assert_eq!(ev.our_skill, "天光", "配装应选克制技而非纯威力技");
        assert_eq!(out.candidates[0].direction, "magical");
        assert!(!out.candidates[0].reasons.is_empty(), "理由必须含实证人话");
    }

    /// threat_aware_skills_v2：克制技优先、同属性去重、余位补威力。
    #[test]
    fn v2_loadout_dedupes_types() {
        let skills = vec![
            skill("彗星", "normal", "magical", 240),
            skill("天光", "light", "magical", 95),
            skill("虹光冲击", "light", "magical", 100),
        ];
        let threat_defs = vec![vec![ElementType::Dark]];
        let picked = threat_aware_skills_v2(&skills, &threat_defs, true);
        assert!(picked.contains(&"虹光冲击".to_string()));
        assert!(!picked.contains(&"天光".to_string()), "同属性只取威力高者");
        assert!(picked.contains(&"彗星".to_string()), "余位补纯威力");
    }

    /// ADR-093 二批：对方侧实证按假设配装（性格/天分）计算 = 「常见对局」语义——
    /// 天分生命 IV60 抬对方 HP，性格物攻↑ 抬对方伤害；未带配装保持保守基准。
    #[test]
    fn v2_threat_build_hints_shift_evidence() {
        let threat = |build: Option<ThreatV2>| {
            let mut t = ThreatV2 {
                family_id: 1, pet_name: "测试威胁".into(),
                defensive_types: vec!["normal".into()],
                stats: StatsLite { hp: 100, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 },
                attack_skills: vec![skill("撞击", "normal", "physical", 80)],
                ..Default::default()
            };
            if let Some(b) = build {
                t.nature_up = b.nature_up;
                t.nature_down = b.nature_down;
                t.talent_stats = b.talent_stats;
            }
            t
        };
        let run = |t: ThreatV2| {
            suggest_counter_pick_v2(&CounterPickV2Input {
                members: vec![member(&["water"], &["normal"])],
                threats: vec![t],
                candidates: vec![CandidateV2 {
                    family_id: 10, pet_name: "候选".into(),
                    defensive_types: vec!["normal".into()],
                    stats: StatsLite { hp: 100, attack: 120, magic_attack: 10, defense: 100, magic_defense: 100, speed: 100 },
                    attack_skills: vec![skill("重击", "normal", "physical", 100)],
                }],
                exclude_family_ids: vec![], top_n: 1,
            })
        };
        let plain = run(threat(None));
        let dressed = run(threat(Some(ThreatV2 {
            nature_up: Some("attack".into()),
            nature_down: Some("speed".into()),
            talent_stats: vec!["hp".into(), "attack".into(), "defense".into()],
            ..Default::default()
        })));
        let e0 = &plain.candidates[0].evidence[0];
        let e1 = &dressed.candidates[0].evidence[0];
        assert!(e1.their_hp > e0.their_hp,
            "天分生命 IV60 ⇒ 对方 HP 上升（{} → {}）", e0.their_hp, e1.their_hp);
        assert!(e1.their_damage > e0.their_damage,
            "性格物攻↑ ⇒ 对方对我期望伤害上升（{} → {}）", e0.their_damage, e1.their_damage);
    }

    /// 未知维键 → 保守回退（不 panic、数值不变形）。
    #[test]
    fn v2_threat_build_unknown_keys_fall_back() {
        let base = |t: ThreatV2| {
            suggest_counter_pick_v2(&CounterPickV2Input {
                members: vec![member(&["water"], &["normal"])],
                threats: vec![t],
                candidates: vec![CandidateV2 {
                    family_id: 10, pet_name: "候选".into(),
                    defensive_types: vec!["normal".into()],
                    stats: StatsLite { hp: 100, attack: 120, magic_attack: 10, defense: 100, magic_defense: 100, speed: 100 },
                    attack_skills: vec![skill("重击", "normal", "physical", 100)],
                }],
                exclude_family_ids: vec![], top_n: 1,
            })
        };
        let plain_threat = || ThreatV2 {
            family_id: 1, pet_name: "测试威胁".into(),
            defensive_types: vec!["normal".into()],
            stats: StatsLite { hp: 100, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 },
            attack_skills: vec![skill("撞击", "normal", "physical", 80)],
            ..Default::default()
        };
        let mut weird = plain_threat();
        weird.nature_up = Some("banana".into());
        weird.nature_down = Some("kiwi".into());
        weird.talent_stats = vec!["mango".into()];
        let e_plain = &base(plain_threat()).candidates[0].evidence[0];
        let e_weird = &base(weird).candidates[0].evidence[0];
        assert_eq!(e_plain.their_hp, e_weird.their_hp);
        assert_eq!(e_plain.their_damage, e_weird.their_damage);
    }
}
