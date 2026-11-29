//! `probe_rules` —— RM-ARCH-007 离线段第一批：回放闸**规则性预期探针**（数值型前两条）。
//!
//! ## 当前实际实现效果（不写计划，只写已实现）
//!
//! 输入 = `battle_replay_gate` 回放产出的 0x1324 perform 事件流（`(seq, PerformEvent)`，
//! seq 升序）+ 种子库技能能耗表；输出 = 逐条探针发现（JSON），每条带四分类：
//!
//! | 分类 | 本批语义（离线段边界，报告里必须带 `boundary_note`） |
//! |---|---|
//! | `engine_rule_violation` | **协议自身**违反游戏规则预期（协议内部可证的矛盾：击杀钳制算术不符等）。本批无引擎参与，**不是**「引擎实现错」——引擎对拍属 RM-ARCH-007 第二段（依赖 ADR-329 收敛 battle_session） |
//! | `protocol_field_missing` | 对账所需字段缺失或账目断裂（前后观测拼不出合法转移） |
//! | `data_mapping_error` | 协议技能 id 在种子库 `assets/seed_data/skills.json` 查无条目（映射断裂；多为变体/动态技 id） |
//! | `probe_inconclusive` | 干扰无法在协议内排除（能耗修正场等），**不硬判**（L1-019） |
//!
//! ### 探针 1：能耗一致性（`energy_cost_consistency`）
//!
//! 施放技能（et=1）后该宠能量变化应等于技能声明能耗（种子库 `cost.base`；协议帧内无
//! 能耗声明字段可用，种子库是本批唯一能耗来源——如实登记）。实测五局语料（2026-11-10）：
//! 94 吻合 / 11 不吻合，且不吻合样本的技能描述文本自证了减耗修正场的存在（超导
//! 「能耗-2」/ 天洪「能耗永久-6」/ 冲撞「回合结束能耗永久-1」），修正激活态协议不可见
//! ⇒ **不吻合一律 `probe_inconclusive`**，逐条记录观测值供人工归因。能耗账目链（前次
//! `energy_after` + 本次 `delta` == 本次 `energy_after`，增益块同样入账）断裂时为硬发现
//! `protocol_field_missing`（能量变化无对应块）。
//!
//! ### 探针 2：伤害↔HP 差分（`damage_hp_differential`）
//!
//! et=4 伤害块（`damage`/`overflow`）与同事件同目标 HP 块（`hp_change`/`hp_after`）配对：
//! 非击杀段 `|hp_change| == damage`；击杀段（`overflow < 0`，或伤害超余量且无 overflow）
//! 钳制 `|hp_change| == damage + overflow`（= 余量）且 `hp_after == 0`。违反 ⇒
//! `engine_rule_violation`（协议自身算术矛盾）。治疗块（正 `hp_change`，实测 et=5）无
//! 伤害预期，仅入账目链。HP 账目链断裂（prev + change != after）⇒ `protocol_field_missing`。
//! 伤害侧未知（HP 有变化无 damage 块 / damage 块无 HP 对）按**事件连续游程**累计：连续
//! ≥3 个无法对账事件 ⇒ 一条 `protocol_field_missing` 汇总；不足阈值 ⇒ 一条
//! `probe_inconclusive` 汇总（RM-ARCH-007「连续多帧无法对账」口径；游程内成功配对即打断）。
//!
//! ### 实测形态依据（五局真实语料，2026-11-10 勘察）
//!
//! - et=1 恒为扣减（能量块 `target` = 施放者槽位，125/125 负 delta）；能量**增益**在
//!   et=6 事件（29/29 正 delta）；治疗（正 `hp_change`）在 et=5 事件——et=5/6 的事件类型
//!   归属为本仓实测归纳，faint.rs 的 ADR-102 只登记了块字段语义；
//! - 非击杀段 `overflow` 恒 0、击杀段 `overflow = 余量 − 伤害`（负）；`overflow > 0`
//!   形态未见 ⇒ 出现时 `probe_inconclusive` 不硬判；
//! - 能耗块在扣减为 0 时协议可不发包（cost>0 的施放无能量块，与「减耗至 0」相容，
//!   无法确证 ⇒ 只计数不判）。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层零平台依赖）、L1-016/L2-011（消费既有 `faint` 唯一
//! 提取实现，不重写走查）、L1-019（语义不确定一律 `probe_inconclusive`，不启发式硬判）、
//! L2-004（可脱离平台单测）、L2-015（零 panic、零新增依赖）。

use std::collections::BTreeMap;

use crate::faint::PerformEvent;
use serde::{Deserialize, Serialize};

/// 探针报告 schema 版本（消费端兼容判据）。
pub const PROBE_SCHEMA: &str = "replay_probe/v1";

/// 探针 1 名称（报告 `findings[].probe` 与分节键同源）。
pub const PROBE_ENERGY: &str = "energy_cost_consistency";
/// 探针 2 名称。
pub const PROBE_DAMAGE_HP: &str = "damage_hp_differential";

/// 四分类（RM-ARCH-007 差异分类；snake_case 出 JSON）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProbeClassification {
    /// 本批 = 协议自身违反游戏规则预期（无引擎参与；见模块头边界说明）。
    EngineRuleViolation,
    /// 对账所需字段缺失 / 前后观测账目断裂。
    ProtocolFieldMissing,
    /// 协议技能 id ↔ 种子库映射断裂。
    DataMappingError,
    /// 干扰无法在协议内排除，不硬判。
    ProbeInconclusive,
}

impl ProbeClassification {
    /// 机读短码（JSON 值）。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::EngineRuleViolation => "engine_rule_violation",
            Self::ProtocolFieldMissing => "protocol_field_missing",
            Self::DataMappingError => "data_mapping_error",
            Self::ProbeInconclusive => "probe_inconclusive",
        }
    }
}

/// 一条探针发现（报告逐条输出：探针名 / 帧序号 / 双方观测值 / 差异 / 四分类）。
#[derive(Debug, Clone)]
pub struct ProbeFinding {
    /// 探针名（`PROBE_ENERGY` / `PROBE_DAMAGE_HP`）。
    pub probe: &'static str,
    /// 帧 seq（`battle_replay` 解码序）。
    pub seq: u32,
    /// 四分类。
    pub classification: ProbeClassification,
    /// 人读细节（含归因提示，不猜）。
    pub detail: String,
    /// 协议侧观测值。
    pub observed: serde_json::Value,
    /// 规则预期值。
    pub expected: serde_json::Value,
    /// 观测 − 预期的数值差异（无统一量纲时为 `None`，细节里给文字说明）。
    pub difference: Option<serde_json::Value>,
}

impl ProbeFinding {
    fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "probe": self.probe,
            "seq": self.seq,
            "classification": self.classification.as_str(),
            "detail": self.detail,
            "observed": self.observed,
            "expected": self.expected,
            "difference": self.difference,
        })
    }
}

/// 种子库单技能能耗条目（`assets/seed_data/skills.json` 只读投影）。
#[derive(Debug, Clone, Default)]
pub struct SkillCostEntry {
    /// 技能名（人工归因用；可缺）。
    pub name: Option<String>,
    /// 声明能耗 `cost.base`；`None` = 表内该技能无 cost 声明（无法比对）。
    pub base: Option<i64>,
}

/// 技能能耗表（id → 条目）。来源 = 种子库 `skills.json`（单一真相源，运行时只读加载，
/// 不复制进 crate——协议内无帧级能耗声明字段，这是本批唯一能耗来源，如实登记）。
#[derive(Debug, Clone, Default)]
pub struct SkillCostTable {
    entries: BTreeMap<u64, SkillCostEntry>,
}

/// `skills.json` 的最小只读投影（只取本探针需要的字段；多余字段忽略，不校验全 schema）。
#[derive(Deserialize)]
struct SkillSeedRow {
    id: u64,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    cost: Option<SkillSeedCost>,
}

#[derive(Deserialize)]
struct SkillSeedCost {
    #[serde(default)]
    base: Option<i64>,
}

impl SkillCostTable {
    /// 从 `skills.json` 文本构建（纯解析零 IO；解析失败如实返回错误串）。
    pub fn from_json_str(text: &str) -> Result<Self, String> {
        #[derive(Deserialize)]
        struct Wrapper {
            #[serde(default)]
            skills: Vec<SkillSeedRow>,
        }
        let parsed: Wrapper =
            serde_json::from_str(text).map_err(|e| format!("skills.json 解析失败: {e}"))?;
        let mut entries = BTreeMap::new();
        for row in parsed.skills {
            // 同 id 重复条目：后者覆盖（实测表内存在重复行，值相同，覆盖无害）。
            entries.insert(
                row.id,
                SkillCostEntry { name: row.name, base: row.cost.and_then(|c| c.base) },
            );
        }
        Ok(Self { entries })
    }

    /// 条目数（报告可见性）。
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// 是否为空表。
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    fn get(&self, id: u64) -> Option<&SkillCostEntry> {
        self.entries.get(&id)
    }
}

/// 活跃技 id 段（7xxxxxx；200xxx 为特性段伪施放、无能耗声明预期，不入能耗分母）。
const ACTIVE_SKILL_MIN: u64 = 7_000_000;
/// 活跃技 id 段上界。
const ACTIVE_SKILL_MAX: u64 = 7_999_999;

/// 「连续无法对账」升级阈值（RM-ARCH-007：连续多帧 ⇒ protocol_field_missing）。
const UNACCOUNTED_ESCALATION: usize = 3;

/// 单条发现列表上限（防极端语料刷屏；超限截断并在 `truncated` 里如实计数）。
const FINDINGS_CAP: usize = 200;

/// 双探针总入口：事件流 + 能耗表 → 报告 JSON（`battle_replay_gate` 嵌入 `probes` 键）。
///
/// 纯函数（同一输入恒同一输出）；无 IO、无 panic。`cost_table_loaded = false` 时
/// 能耗比对降级为 `probe_inconclusive`（表未加载，差异值照记）。
pub fn run_probes(
    events: &[(u32, PerformEvent)],
    costs: &SkillCostTable,
    cost_table_loaded: bool,
) -> serde_json::Value {
    let energy = run_energy_probe(events, costs, cost_table_loaded);
    let damage = run_damage_probe(events);
    serde_json::json!({
        "schema": PROBE_SCHEMA,
        "boundary_note": "engine_rule_violation 在本离线段 = 协议自身违反游戏规则预期"
            .to_string()
            + "（协议内部可证矛盾），非引擎实现错误；引擎对拍属 RM-ARCH-007 第二段"
            + "（依赖 ADR-329 收敛 battle_session）",
        "cost_table": {
            "loaded": cost_table_loaded,
            "entries": if cost_table_loaded { costs.len() } else { 0 },
        },
        PROBE_ENERGY: energy,
        PROBE_DAMAGE_HP: damage,
    })
}

// ==================== 探针 1：能耗一致性 ====================

/// 能量账本键 = 同步块 `target`（et=1 实测 = 施放者槽位）。
fn run_energy_probe(
    events: &[(u32, PerformEvent)],
    costs: &SkillCostTable,
    cost_table_loaded: bool,
) -> serde_json::Value {
    let mut findings: Vec<ProbeFinding> = Vec::new();
    let mut prev_after: BTreeMap<u64, u64> = BTreeMap::new();
    let (mut casts_seen, mut casts_with_block) = (0u64, 0u64);
    let (mut active_evaluated, mut consistent) = (0u64, 0u64);
    let (mut inconclusive, mut mapping_error) = (0u64, 0u64);
    let (mut chain_breaks, mut gain_blocks) = (0u64, 0u64);
    let (mut no_block_cost_positive, mut trait_segment_skipped) = (0u64, 0u64);
    let (mut multi_block_ambiguous, mut no_target_blocks) = (0u64, 0u64);

    for (seq, ev) in events {
        if ev.event_type == 1 {
            casts_seen += 1;
        }
        // 能量块（任意 et 都可能携带；实测 et=1 扣减、et=6 增益）。
        let energy_blocks: Vec<&crate::faint::PetSyncInfo> = ev
            .sync
            .iter()
            .filter(|s| s.energy_delta.is_some() || s.energy_after.is_some())
            .collect();
        if energy_blocks.is_empty() {
            // cost>0 的施放无能量块：与「减耗至 0 后协议不发块」相容，无法确证 ⇒ 只计数。
            if ev.event_type == 1
                && cost_table_loaded
                && ev.skill_id.is_some_and(id_in_active_segment)
                && ev.skill_id.and_then(|id| costs.get(id)).and_then(|c| c.base) > Some(0)
            {
                no_block_cost_positive += 1;
            }
            continue;
        }
        if ev.event_type == 1 {
            casts_with_block += 1;
        }
        for blk in &energy_blocks {
            let Some(target) = blk.target else {
                no_target_blocks += 1; // 无归属的能量块：链与比对都无法进行，不猜
                continue;
            };
            // ① 能量账目链：prev + delta == after（增益块同样入账）。
            if let (Some(delta), Some(after)) = (blk.energy_delta, blk.energy_after) {
                if let Some(prev) = prev_after.get(&target) {
                    if (*prev as i128 + delta as i128) != after as i128 {
                        chain_breaks += 1;
                        let gap = after as i128 - *prev as i128 - delta as i128;
                        findings.push(ProbeFinding {
                            probe: PROBE_ENERGY,
                            seq: *seq,
                            classification: ProbeClassification::ProtocolFieldMissing,
                            detail: format!(
                                "能量账目断裂：上次观测 {prev} + 本块 delta {delta} != 本块 after \
                                 {after}（缺口 {gap}）——能量变化无对应协议块（未建模机制或丢块，不猜）"
                            ),
                            observed: serde_json::json!({
                                "target": target, "prev_after": prev,
                                "energy_delta": delta, "energy_after": after,
                            }),
                            expected: serde_json::json!({
                                "target": target, "energy_after": (*prev as i128 + delta as i128) as i64,
                            }),
                            difference: Some(serde_json::json!(gap as i64)),
                        });
                    }
                }
                if delta > 0 {
                    gain_blocks += 1; // 增益块（et=6 实测形态）：只入账，无声明预期可比
                }
                prev_after.insert(target, after);
            } else if let Some(after) = blk.energy_after {
                prev_after.insert(target, after); // 只有终值：入账，链无法核对
            }
        }
        // ② 能耗比对（仅 et=1 施放）。
        if ev.event_type != 1 {
            continue;
        }
        if energy_blocks.len() > 1 {
            multi_block_ambiguous += 1;
            findings.push(ProbeFinding {
                probe: PROBE_ENERGY,
                seq: *seq,
                classification: ProbeClassification::ProbeInconclusive,
                detail: format!(
                    "施放事件携带 {} 个能量块，扣减归属有歧义，不硬判",
                    energy_blocks.len()
                ),
                observed: serde_json::json!({ "blocks": energy_blocks.len() }),
                expected: serde_json::json!(1),
                difference: None,
            });
            continue;
        }
        let Some(skill) = ev.skill_id else {
            continue; // 无技能 id：比对无从谈起（已计入 casts_with_block）
        };
        let blk = energy_blocks[0];
        let Some(delta) = blk.energy_delta else { continue };
        if !id_in_active_segment(skill) {
            trait_segment_skipped += 1; // 特性段（200xxx）等伪施放：无能耗声明预期
            continue;
        }
        active_evaluated += 1;
        let entry = if cost_table_loaded { costs.get(skill) } else { None };
        match entry {
            None if !cost_table_loaded => {
                inconclusive += 1;
                findings.push(ProbeFinding {
                    probe: PROBE_ENERGY,
                    seq: *seq,
                    classification: ProbeClassification::ProbeInconclusive,
                    detail: "能耗表未加载，无法比对（加载失败原因见 cost_table 节）".into(),
                    observed: serde_json::json!({ "skill": skill, "energy_delta": delta }),
                    expected: serde_json::Value::Null,
                    difference: None,
                });
            }
            None => {
                mapping_error += 1;
                findings.push(ProbeFinding {
                    probe: PROBE_ENERGY,
                    seq: *seq,
                    classification: ProbeClassification::DataMappingError,
                    detail: format!(
                        "技能 {skill} 在种子库 skills.json 查无条目（多为变体/动态技 id，如愿力系 \
                         77001xx、明暗变体 base+1），协议↔种子库映射断裂"
                    ),
                    observed: serde_json::json!({ "skill": skill, "energy_delta": delta }),
                    expected: serde_json::Value::Null,
                    difference: None,
                });
            }
            Some(entry) => match entry.base {
                None => {
                    inconclusive += 1;
                    findings.push(ProbeFinding {
                        probe: PROBE_ENERGY,
                        seq: *seq,
                        classification: ProbeClassification::ProbeInconclusive,
                        detail: format!("技能 {skill} 表内无 cost 声明，无法比对"),
                        observed: serde_json::json!({ "skill": skill, "energy_delta": delta }),
                        expected: serde_json::Value::Null,
                        difference: None,
                    });
                }
                Some(base) => {
                    let expected = -base;
                    if delta == expected {
                        consistent += 1; // 吻合：无发现行（统计可见）
                    } else {
                        inconclusive += 1;
                        findings.push(ProbeFinding {
                            probe: PROBE_ENERGY,
                            seq: *seq,
                            classification: ProbeClassification::ProbeInconclusive,
                            detail: format!(
                                "能耗变化 {delta} != 声明能耗 {expected}（技能 {:?}）：能耗修正场可能\
                                 （技能自带减耗如超导-2/天洪-6、冻结增耗、特性、明暗暗耗——修正激活态\
                                 协议不可见），不硬判，供人工归因",
                                entry.name.clone().unwrap_or_default()
                            ),
                            observed: serde_json::json!({
                                "skill": skill, "skill_name": entry.name,
                                "energy_delta": delta, "energy_after": blk.energy_after,
                            }),
                            expected: serde_json::json!({
                                "declared_cost": base, "energy_delta": expected,
                            }),
                            difference: Some(serde_json::json!(delta - expected)),
                        });
                    }
                }
            },
        }
    }

    findings_to_section(findings, serde_json::json!({
        "casts_seen": casts_seen,
        "casts_with_energy_block": casts_with_block,
        "active_segment_evaluated": active_evaluated,
        "consistent": consistent,
        "inconclusive": inconclusive,
        "data_mapping_error": mapping_error,
        "chain_breaks": chain_breaks,
        "gain_blocks": gain_blocks,
        "no_block_cost_positive": no_block_cost_positive,
        "trait_segment_skipped": trait_segment_skipped,
        "multi_block_ambiguous": multi_block_ambiguous,
        "no_target_blocks": no_target_blocks,
    }))
}

fn id_in_active_segment(id: u64) -> bool {
    (ACTIVE_SKILL_MIN..=ACTIVE_SKILL_MAX).contains(&id)
}

// ==================== 探针 2：伤害↔HP 差分 ====================

/// 一个 HP 块在本事件内的对账形态。
enum HpPairing {
    /// 与同事件同目标第 i 个伤害块配对成功。
    Paired { damage: u64, overflow: Option<i64> },
    /// 无伤害块且变化为正 = 治疗块（et=5 实测形态）：无伤害预期，仅链核对。
    Heal,
    /// 无伤害块且变化 ≤ 0：伤害未知 ⇒ 无法对账。
    HpOnly,
    /// 零变化孤立块：无对账预期，只计数。
    ZeroIsolated,
}

/// 钳制核对前的预期推导（不可判时显式说不可判，不猜）。
enum ExpectedChange {
    /// prev 未知且 overflow 缺失 ⇒ 是否击杀钳制不可判（|change|<damage 既可能是钳制）。
    Unknown,
    /// overflow > 0：五局实测未见形态（非击杀恒 0 / 击杀恒负），语义未定。
    UnshapedOverflow(i64),
    /// 可计算：预期实扣（负值或 0）+ 是否击杀段。
    Compute { expected: i64, kill: bool },
}

fn expected_hp_change(damage: u64, overflow: Option<i64>, prev: Option<u64>) -> ExpectedChange {
    if let Some(o) = overflow {
        if o > 0 {
            return ExpectedChange::UnshapedOverflow(o);
        }
        if o < 0 {
            // 击杀段：|实扣| = damage + overflow（= 余量）；i128 防溢出。
            let expected = -(damage as i128 + o as i128);
            return ExpectedChange::Compute { expected: expected as i64, kill: true };
        }
        // overflow == 0：非击杀（击杀恒负；恰好打死的边界 |change|==damage 仍成立）。
        return ExpectedChange::Compute { expected: -(damage as i64), kill: false };
    }
    match prev {
        Some(p) if damage as u128 > p as u128 => {
            // 无 overflow 字段但伤害超余量 ⇒ 钳制到余量。
            ExpectedChange::Compute { expected: -(p as i64), kill: true }
        }
        Some(_) => ExpectedChange::Compute { expected: -(damage as i64), kill: false },
        None => ExpectedChange::Unknown,
    }
}

fn run_damage_probe(events: &[(u32, PerformEvent)]) -> serde_json::Value {
    let mut findings: Vec<ProbeFinding> = Vec::new();
    let mut prev_hp: BTreeMap<u64, u64> = BTreeMap::new();
    let (mut pairs_evaluated, mut pairs_consistent) = (0u64, 0u64);
    let (mut clamp_violations, mut chain_breaks) = (0u64, 0u64);
    // 与钳制违规同块的链断裂：并入违规行不另起一行（`chain_breaks` 与发现行 1:1）。
    let mut chain_breaks_merged = 0u64;
    let (mut heals_observed, mut unaccounted_blocks) = (0u64, 0u64);
    let (mut first_observations, mut unknown_overflow_shape) = (0u64, 0u64);
    let (mut zero_isolated, mut zero_damage_pairs) = (0u64, 0u64);
    // 「连续无法对账」游程（事件粒度）：本事件无法对账 ⇒ 游程 +1；成功配对 ⇒ 清零；
    // 与本探针无关的事件（无相关块）不打断游程——连续性按「对账失败事件聚集」口径。
    let mut run_len: usize = 0;
    let mut best_run: usize = 0;
    let mut first_unaccounted_seq: Option<u32> = None;

    for (seq, ev) in events {
        // 同事件内按 target 分组配对（AOE 多目标 / 多段连击按出现序 zip）。
        let mut dmg_by_target: BTreeMap<u64, Vec<&crate::faint::PetSyncInfo>> = BTreeMap::new();
        let mut hp_by_target: BTreeMap<u64, Vec<&crate::faint::PetSyncInfo>> = BTreeMap::new();
        for blk in &ev.sync {
            let has_dmg = blk.damage.is_some() || blk.overflow.is_some();
            let has_hp = blk.hp_change.is_some();
            let Some(target) = blk.target else { continue };
            match (has_dmg, has_hp) {
                (true, false) => dmg_by_target.entry(target).or_default().push(blk),
                (_, true) => hp_by_target.entry(target).or_default().push(blk),
                _ => {} // 双侧皆无：与本探针无关（buff 层数块等）
            }
        }
        let mut event_had_unaccounted = false;
        let mut event_had_success = false;

        for (target, hps) in &hp_by_target {
            let dmgs = dmg_by_target.get(target).cloned().unwrap_or_default();
            for (i, hp) in hps.iter().enumerate() {
                let change = hp.hp_change.unwrap_or(0);
                let after = hp.hp_after;
                let pairing = match (dmgs.get(i), change) {
                    (Some(d), _) => HpPairing::Paired {
                        damage: d.damage.unwrap_or(0),
                        overflow: d.overflow,
                    },
                    (None, ch) if ch > 0 => HpPairing::Heal,
                    (None, 0) => HpPairing::ZeroIsolated,
                    (None, _) => HpPairing::HpOnly,
                };
                // 账目链缺口（所有 HP 块通用：伤害 / 治疗 / 伤害未知 / 零变化）。
                let prev = prev_hp.get(target).copied();
                let chain_gap: Option<i128> = match (prev, after) {
                    (Some(p), Some(a)) => Some(a as i128 - p as i128 - change as i128),
                    _ => None, // 首观测或无终值：链无法核对
                };
                let chain_broken = chain_gap.is_some_and(|g| g != 0);
                // 本块是否已报钳制违规：是 ⇒ 该块 change 本身不可信，由它推出的链断裂
                // 不是独立证据，并入违规行（`chain_also_broken`），不另起一行重复计数。
                let mut clamp_violated = false;
                match pairing {
                    HpPairing::ZeroIsolated => zero_isolated += 1,
                    HpPairing::Heal => heals_observed += 1,
                    HpPairing::HpOnly => {
                        unaccounted_blocks += 1;
                        event_had_unaccounted = true;
                        first_unaccounted_seq.get_or_insert(*seq);
                    }
                    HpPairing::Paired { damage, overflow } => {
                        if damage == 0 && change == 0 {
                            zero_damage_pairs += 1; // 零伤零扣块（实测存在，如 7180110 连击段）
                        }
                        match expected_hp_change(damage, overflow, prev) {
                            ExpectedChange::Unknown => first_observations += 1,
                            ExpectedChange::UnshapedOverflow(o) => {
                                unknown_overflow_shape += 1;
                                findings.push(ProbeFinding {
                                    probe: PROBE_DAMAGE_HP,
                                    seq: *seq,
                                    classification: ProbeClassification::ProbeInconclusive,
                                    detail: format!(
                                        "overflow={o} > 0：五局实测未见形态（非击杀恒 0、击杀恒负），\
                                         语义未定不硬判（登记待实机取证）"
                                    ),
                                    observed: serde_json::json!({
                                        "target": target, "damage": damage,
                                        "overflow": o, "hp_change": change, "hp_after": after,
                                    }),
                                    expected: serde_json::Value::Null,
                                    difference: None,
                                });
                            }
                            ExpectedChange::Compute { expected, kill } => {
                                pairs_evaluated += 1;
                                if change != expected {
                                    clamp_violations += 1;
                                    clamp_violated = true;
                                    findings.push(ProbeFinding {
                                        probe: PROBE_DAMAGE_HP,
                                        seq: *seq,
                                        classification: ProbeClassification::EngineRuleViolation,
                                        detail: format!(
                                            "伤害↔实扣差分不符：{}段 damage={damage} 而实扣 {change}\
                                             （预期 {expected}{}）——协议内部矛盾（本批语义：协议自身\
                                             违反游戏规则预期）",
                                            if kill { "击杀钳制" } else { "非击杀" },
                                            if kill { "，击杀段 hp_after 应为 0" } else { "" },
                                        ),
                                        observed: serde_json::json!({
                                            "target": target, "damage": damage,
                                            "overflow": overflow, "hp_change": change,
                                            "hp_after": after, "prev_hp": prev,
                                            "chain_also_broken": chain_broken,
                                            "chain_gap": chain_gap.map(|g| g as i64),
                                        }),
                                        expected: serde_json::json!({ "hp_change": expected }),
                                        difference: Some(serde_json::json!(
                                            (change as i128 - expected as i128) as i64
                                        )),
                                    });
                                } else if kill && after.is_some_and(|a| a != 0) {
                                    clamp_violations += 1;
                                    clamp_violated = true;
                                    findings.push(ProbeFinding {
                                        probe: PROBE_DAMAGE_HP,
                                        seq: *seq,
                                        classification: ProbeClassification::EngineRuleViolation,
                                        detail: format!(
                                            "击杀段 hp_after={after:?} 应为 0——协议内部矛盾"
                                        ),
                                        observed: serde_json::json!({
                                            "target": target, "damage": damage,
                                            "overflow": overflow, "hp_change": change,
                                            "hp_after": after, "prev_hp": prev,
                                            "chain_also_broken": chain_broken,
                                            "chain_gap": chain_gap.map(|g| g as i64),
                                        }),
                                        expected: serde_json::json!({ "hp_after": 0 }),
                                        difference: after.map(|a| serde_json::json!(a as i64)),
                                    });
                                } else {
                                    pairs_consistent += 1;
                                    event_had_success = true;
                                }
                            }
                        }
                    }
                }
                // HP 账目链：prev + change == after。对**所有** HP 块生效（伤害 / 治疗 /
                // 伤害未知 / 零变化）；已报钳制违规的块并入违规行，只计数不另起一行。
                if chain_broken {
                    if clamp_violated {
                        chain_breaks_merged += 1;
                    } else if let (Some(prev), Some(after), Some(gap)) = (prev, after, chain_gap) {
                        chain_breaks += 1;
                        findings.push(ProbeFinding {
                            probe: PROBE_DAMAGE_HP,
                            seq: *seq,
                            classification: ProbeClassification::ProtocolFieldMissing,
                            detail: format!(
                                "HP 账目断裂：上次观测 {prev} + 本块变化 {change} != 本块 after \
                                 {after}（缺口 {gap}）——HP 变化无对应协议块（无块伤害/回复或\
                                 块值矛盾，不猜）"
                            ),
                            observed: serde_json::json!({
                                "target": target, "prev_hp": prev,
                                "hp_change": change, "hp_after": after,
                            }),
                            expected: serde_json::json!({
                                "target": target,
                                "hp_after": (prev as i128 + change as i128) as i64,
                            }),
                            difference: Some(serde_json::json!(gap as i64)),
                        });
                    }
                }
                // 账本推进：终值是权威观测（无论对账结果）。
                if let Some(after) = hp.hp_after {
                    prev_hp.insert(*target, after);
                }
            }
        }
        // 伤害侧孤立块（有 damage 无 HP 对）：计入无法对账。
        for (target, dmgs) in &dmg_by_target {
            let hp_count = hp_by_target.get(target).map(Vec::len).unwrap_or(0);
            if dmgs.len() > hp_count {
                let extra = (dmgs.len() - hp_count) as u64;
                unaccounted_blocks += extra;
                event_had_unaccounted = true;
                first_unaccounted_seq.get_or_insert(*seq);
            }
        }
        // 游程推进（事件粒度）。
        if event_had_unaccounted {
            run_len += 1;
            best_run = best_run.max(run_len);
        } else if event_had_success {
            run_len = 0;
        }
    }

    // 无法对账的汇总发现（升级口径见模块头）。
    if unaccounted_blocks > 0 {
        let classification = if best_run >= UNACCOUNTED_ESCALATION {
            ProbeClassification::ProtocolFieldMissing
        } else {
            ProbeClassification::ProbeInconclusive
        };
        findings.push(ProbeFinding {
            probe: PROBE_DAMAGE_HP,
            seq: first_unaccounted_seq.unwrap_or(0),
            classification,
            detail: format!(
                "共 {unaccounted_blocks} 块伤害↔HP 无法对账（最大连续 {best_run} 个事件，阈值 \
                 {UNACCOUNTED_ESCALATION}）：{}",
                if best_run >= UNACCOUNTED_ESCALATION {
                    "连续多帧缺伤害/HP 侧字段 ⇒ 协议字段缺失"
                } else {
                    "未达升级阈值，伤害侧未知不硬判"
                }
            ),
            observed: serde_json::json!({
                "unaccounted_blocks": unaccounted_blocks,
                "max_consecutive_events": best_run,
            }),
            expected: serde_json::json!(0),
            difference: Some(serde_json::json!(unaccounted_blocks as i64)),
        });
    }

    findings_to_section(findings, serde_json::json!({
        "pairs_evaluated": pairs_evaluated,
        "pairs_consistent": pairs_consistent,
        "clamp_violations": clamp_violations,
        "chain_breaks": chain_breaks,
        "chain_breaks_merged_into_violation": chain_breaks_merged,
        "heals_observed": heals_observed,
        "unaccounted_blocks": unaccounted_blocks,
        "first_observations_no_prev": first_observations,
        "unknown_overflow_shape": unknown_overflow_shape,
        "zero_change_isolated": zero_isolated,
        "zero_damage_pairs": zero_damage_pairs,
    }))
}

fn findings_to_section(findings: Vec<ProbeFinding>, stats: serde_json::Value) -> serde_json::Value {
    let total = findings.len();
    let truncated = total.saturating_sub(FINDINGS_CAP);
    let rows: Vec<serde_json::Value> =
        findings.iter().take(FINDINGS_CAP).map(ProbeFinding::to_json).collect();
    serde_json::json!({
        "findings": rows,
        "findings_total": total,
        "truncated": truncated,
        "stats": stats,
    })
}

// ==================== 测试（每条探针 ≥1 正例 ≥1 反例 ≥1 inconclusive） ====================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::faint::{PerformEvent, PetSyncInfo};

    fn sync(target: u64) -> PetSyncInfo {
        PetSyncInfo { target: Some(target), ..Default::default() }
    }

    /// et=1 施放事件：单能量块。
    fn cast(seq: u32, skill: u64, target: u64, delta: i64, after: u64) -> (u32, PerformEvent) {
        let mut blk = sync(target);
        blk.energy_delta = Some(delta);
        blk.energy_after = Some(after);
        (
            seq,
            PerformEvent {
                event_type: 1,
                index: 0,
                ordinal: 0,
                packet_index: 0,
                skill_id: Some(skill),
                actor_slot: Some(target),
                actor_side: None,
                actor_player_id: None,
                target_side: None,
                target_cluster: None,
                dead: None,
                sync: vec![blk],
                effect: None,
                change: None,
                pet_id: None,
                skill_bar: Vec::new(),
                weather: None,
            revive: None,
            supply: None,
            resonance: None,
            },
        )
    }

    /// et=4 伤害事件：同目标 damage 块 + hp 块（实测两块分离形态）。
    /// `change = None` 的辅助块构造见各测试（retain 出需要的块）。
    #[allow(clippy::too_many_arguments)]
    fn hit(
        seq: u32,
        skill: u64,
        target: u64,
        damage: Option<u64>,
        overflow: Option<i64>,
        change: Option<i64>,
        after: Option<u64>,
    ) -> (u32, PerformEvent) {
        let mut blocks = Vec::new();
        if damage.is_some() || overflow.is_some() {
            let mut d = sync(target);
            d.damage = damage;
            d.overflow = overflow;
            blocks.push(d);
        }
        if change.is_some() || after.is_some() {
            let mut h = sync(target);
            h.hp_change = change;
            h.hp_after = after;
            blocks.push(h);
        }
        (
            seq,
            PerformEvent {
                event_type: 4,
                index: 0,
                ordinal: 0,
                packet_index: 0,
                skill_id: Some(skill),
                actor_slot: None,
                actor_side: None,
                actor_player_id: None,
                target_side: None,
                target_cluster: None,
                dead: None,
                sync: blocks,
                effect: None,
                change: None,
                pet_id: None,
                skill_bar: Vec::new(),
                weather: None,
            revive: None,
            supply: None,
            resonance: None,
            },
        )
    }

    fn costs() -> SkillCostTable {
        SkillCostTable::from_json_str(
            r#"{"skills":[
                {"id":7000090,"name":"背袭","cost":{"base":2,"turn_reduction":0}},
                {"id":7110200,"name":"超导","cost":{"base":3,"turn_reduction":0}}
            ]}"#,
        )
        .expect("解析测试表")
    }

    fn findings_of(report: &serde_json::Value, probe: &str) -> Vec<serde_json::Value> {
        report[probe]["findings"].as_array().cloned().unwrap_or_default()
    }

    // ---------- 探针 1 正例 / 反例 / inconclusive ----------

    #[test]
    fn energy_consistent_when_delta_matches_declared_cost() {
        let events = vec![cast(10, 7000090, 2, -2, 8)];
        let report = run_probes(&events, &costs(), true);
        assert!(findings_of(&report, PROBE_ENERGY).is_empty(), "{report}");
        assert_eq!(report[PROBE_ENERGY]["stats"]["consistent"], 1);
        assert_eq!(report[PROBE_ENERGY]["stats"]["active_segment_evaluated"], 1);
    }

    #[test]
    fn energy_chain_break_is_protocol_field_missing() {
        // 8 →（delta -2，与 cost 吻合不触发能耗比对发现）应到 6，实到 7 ⇒ 账目断裂（+1 无块）。
        let events = vec![cast(10, 7000090, 2, -2, 8), cast(11, 7000090, 2, -2, 7)];
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_ENERGY);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "protocol_field_missing");
        assert_eq!(rows[0]["seq"], 11);
        assert_eq!(rows[0]["difference"], 1);
    }

    #[test]
    fn energy_cost_mismatch_is_inconclusive_not_violation() {
        // 超导自带「迸发：能耗-2」（3-2=1）：不吻合必须是 inconclusive，绝不硬判。
        let events = vec![cast(10, 7110200, 2, -1, 9)];
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_ENERGY);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "probe_inconclusive");
        assert_eq!(rows[0]["observed"]["energy_delta"], -1);
        assert_eq!(rows[0]["expected"]["declared_cost"], 3);
    }

    #[test]
    fn energy_unknown_skill_id_is_data_mapping_error() {
        let events = vec![cast(10, 718_0211, 2, -3, 7)]; // 表外变体 id
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_ENERGY);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "data_mapping_error");
    }

    #[test]
    fn energy_trait_segment_and_gain_blocks_are_not_judged() {
        // et=6 增益块（+2）：入账不判；随后 et=1 特性段施放（200xxx）不入分母，账目连续。
        let mut gain = cast(10, 0, 2, 2, 10);
        gain.1.event_type = 6;
        gain.1.skill_id = None;
        let trait_cast = cast(11, 200_091, 2, -1, 9); // 特性段；10-1=9 账目连续
        let report = run_probes(&[gain, trait_cast], &costs(), true);
        assert!(findings_of(&report, PROBE_ENERGY).is_empty(), "{report}");
        assert_eq!(report[PROBE_ENERGY]["stats"]["gain_blocks"], 1);
        assert_eq!(report[PROBE_ENERGY]["stats"]["trait_segment_skipped"], 1);
    }

    #[test]
    fn energy_cost_positive_cast_without_block_is_counted_not_judged() {
        // 冲撞（表内无此 id，换用 7000090 cost=2）无能量块：只计数，不产发现。
        let mut ev = cast(10, 7000090, 2, 0, 0);
        ev.1.sync.clear(); // 去掉能量块
        let report = run_probes(&[ev], &costs(), true);
        assert!(findings_of(&report, PROBE_ENERGY).is_empty(), "{report}");
        assert_eq!(report[PROBE_ENERGY]["stats"]["no_block_cost_positive"], 1);
    }

    // ---------- 探针 2 正例 / 反例 / inconclusive ----------

    #[test]
    fn damage_consistent_full_chain() {
        // 首击（无 prev、overflow=0 非击杀可判）398→238；次击 238→220 连击链核对。
        let events = vec![
            hit(10, 7000090, 1, Some(160), Some(0), Some(-160), Some(238)),
            hit(11, 7000090, 1, Some(18), Some(0), Some(-18), Some(220)),
        ];
        let report = run_probes(&events, &costs(), true);
        assert!(findings_of(&report, PROBE_DAMAGE_HP).is_empty(), "{report}");
        assert_eq!(report[PROBE_DAMAGE_HP]["stats"]["pairs_consistent"], 2);
        assert_eq!(report[PROBE_DAMAGE_HP]["stats"]["chain_breaks"], 0);
    }

    #[test]
    fn damage_clamp_violation_is_engine_rule_violation() {
        // 非击杀段（overflow=0）damage=100 实扣 -50：协议内部矛盾。
        let events = vec![hit(10, 7000090, 1, Some(100), Some(0), Some(-50), Some(150))];
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_DAMAGE_HP);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "engine_rule_violation");
        assert_eq!(rows[0]["difference"], 50);
    }

    #[test]
    fn damage_chain_break_is_protocol_field_missing() {
        // prev 300 + change -100 = 200 != after 180：缺口 -20（HP 凭空多扣/少扣）。
        let events = vec![
            hit(10, 7000090, 1, Some(1), Some(0), Some(-1), Some(300)),
            hit(11, 7000090, 1, Some(100), Some(0), Some(-100), Some(180)),
        ];
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_DAMAGE_HP);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "protocol_field_missing");
        assert_eq!(rows[0]["difference"], -20);
    }

    #[test]
    fn kill_clamp_consistent_and_violating() {
        // 吻合：damage 582 / overflow -283 / 实扣 -299 / after 0（prev 299）。
        let events = vec![
            hit(10, 7000090, 2, Some(1), Some(0), Some(-1), Some(299)),
            hit(11, 7000090, 2, Some(582), Some(-283), Some(-299), Some(0)),
        ];
        let report = run_probes(&events, &costs(), true);
        assert!(findings_of(&report, PROBE_DAMAGE_HP).is_empty(), "{report}");
        // 违反①：击杀段实扣与 damage+overflow 不符。同块链断裂并入违规行
        // （change 不可信 ⇒ 链断裂非独立证据），不另起一行重复计数。
        let bad = vec![
            hit(10, 7000090, 2, Some(1), Some(0), Some(-1), Some(299)),
            hit(11, 7000090, 2, Some(582), Some(-283), Some(-200), Some(0)),
        ];
        let report = run_probes(&bad, &costs(), true);
        let rows = findings_of(&report, PROBE_DAMAGE_HP);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "engine_rule_violation");
        assert_eq!(rows[0]["observed"]["chain_also_broken"], true, "{rows:?}");
        assert_eq!(rows[0]["observed"]["chain_gap"], -99);
        assert_eq!(report[PROBE_DAMAGE_HP]["stats"]["chain_breaks"], 0);
        assert_eq!(
            report[PROBE_DAMAGE_HP]["stats"]["chain_breaks_merged_into_violation"], 1
        );
        // 违反②：击杀段 after != 0。
        let bad2 = vec![
            hit(10, 7000090, 2, Some(1), Some(0), Some(-1), Some(299)),
            hit(11, 7000090, 2, Some(582), Some(-283), Some(-299), Some(5)),
        ];
        let report = run_probes(&bad2, &costs(), true);
        assert!(
            findings_of(&report, PROBE_DAMAGE_HP)
                .iter()
                .any(|r| r["classification"] == "engine_rule_violation"
                    && r["expected"]["hp_after"] == 0),
            "{report}"
        );
    }

    #[test]
    fn kill_without_overflow_clamps_to_prev() {
        // 无 overflow 字段 + 伤害超余量 ⇒ 钳制到余量 50（协议漏 overflow 的击杀）。
        let events = vec![
            hit(10, 7000090, 1, Some(1), Some(0), Some(-1), Some(50)),
            hit(11, 7000090, 1, Some(120), None, Some(-50), Some(0)),
        ];
        let report = run_probes(&events, &costs(), true);
        assert!(findings_of(&report, PROBE_DAMAGE_HP).is_empty(), "{report}");
        assert_eq!(report[PROBE_DAMAGE_HP]["stats"]["pairs_consistent"], 2);
    }

    #[test]
    fn first_hit_without_prev_and_overflow_is_undecidable() {
        // prev 未知 + overflow 缺失 + |change|<damage：钳制与否不可判 ⇒ 不产发现。
        let events = vec![hit(10, 7000090, 1, Some(100), None, Some(-40), Some(60))];
        let report = run_probes(&events, &costs(), true);
        assert!(findings_of(&report, PROBE_DAMAGE_HP).is_empty(), "{report}");
        assert_eq!(report[PROBE_DAMAGE_HP]["stats"]["first_observations_no_prev"], 1);
    }

    #[test]
    fn hp_loss_without_damage_is_inconclusive_then_escalates() {
        // 单条：HP 变化无 damage 块 ⇒ 伤害未知 ⇒ inconclusive 汇总（账目自洽不误报链）。
        let events = vec![hit(10, 7000090, 1, None, None, Some(-50), Some(100))];
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_DAMAGE_HP);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "probe_inconclusive");
        assert_eq!(rows[0]["observed"]["unaccounted_blocks"], 1);

        // 连续 3 个无法对账事件 ⇒ 升级 protocol_field_missing 汇总（账目自洽：100→50→0）。
        let events: Vec<(u32, PerformEvent)> = vec![
            hit(10, 7000090, 1, None, None, Some(-50), Some(100)),
            hit(11, 7000090, 1, None, None, Some(-50), Some(50)),
            hit(12, 7000090, 1, None, None, Some(-50), Some(0)),
        ];
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_DAMAGE_HP);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "protocol_field_missing");
        assert_eq!(rows[0]["observed"]["max_consecutive_events"], 3);
    }

    #[test]
    fn successful_pairing_breaks_the_unaccounted_run() {
        // 无法对账 ×2 → 成功配对 ×1 → 无法对账 ×2：游程被打断，未达阈值 ⇒ inconclusive。
        let events: Vec<(u32, PerformEvent)> = vec![
            hit(10, 7000090, 1, None, None, Some(-50), Some(200)),
            hit(11, 7000090, 1, None, None, Some(-50), Some(150)),
            hit(12, 7000090, 1, Some(100), Some(0), Some(-100), Some(50)),
            hit(13, 7000090, 1, None, None, Some(-20), Some(30)),
            hit(14, 7000090, 1, None, None, Some(-10), Some(20)),
        ];
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_DAMAGE_HP);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "probe_inconclusive");
        assert_eq!(rows[0]["observed"]["max_consecutive_events"], 2);
    }

    #[test]
    fn heal_chain_break_is_field_missing() {
        // 治疗（正变化）+40：prev 100 应到 140，实到 150 ⇒ 账目断裂（+10 无块）。
        let events = vec![
            hit(10, 7000090, 3, Some(1), Some(0), Some(-1), Some(100)),
            hit(11, 7000090, 3, None, None, Some(40), Some(150)),
        ];
        let report = run_probes(&events, &costs(), true);
        let rows = findings_of(&report, PROBE_DAMAGE_HP);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "protocol_field_missing");
        assert_eq!(rows[0]["difference"], 10);
    }

    // ---------- 表加载 / 报告骨架 ----------

    #[test]
    fn skill_cost_table_parses_seed_shape_and_tolerates_missing_cost() {
        let table = SkillCostTable::from_json_str(
            r#"{"skills":[
                {"id":1,"name":"有耗","cost":{"base":2,"turn_reduction":0}},
                {"id":2,"name":"无耗声明","cost":null},
                {"id":3,"name":"无cost字段"}
            ]}"#,
        )
        .expect("解析");
        assert_eq!(table.len(), 3);
        assert_eq!(table.get(1).and_then(|c| c.base), Some(2));
        assert_eq!(table.get(2).and_then(|c| c.base), None);
        assert_eq!(table.get(3).and_then(|c| c.base), None);
        assert!(SkillCostTable::from_json_str("不是json").is_err());
    }

    #[test]
    fn boundary_note_and_schema_present() {
        let report = run_probes(&[], &SkillCostTable::default(), true);
        assert_eq!(report["schema"], PROBE_SCHEMA);
        assert!(
            report["boundary_note"].as_str().unwrap().contains("协议自身"),
            "{report}"
        );
        assert_eq!(report["cost_table"]["loaded"], true);
    }

    #[test]
    fn unloaded_cost_table_degrades_to_inconclusive() {
        let events = vec![cast(10, 7000090, 2, -2, 8)];
        let report = run_probes(&events, &SkillCostTable::default(), false);
        assert_eq!(report["cost_table"]["loaded"], false);
        let rows = findings_of(&report, PROBE_ENERGY);
        assert_eq!(rows.len(), 1, "{report}");
        assert_eq!(rows[0]["classification"], "probe_inconclusive");
    }
}
