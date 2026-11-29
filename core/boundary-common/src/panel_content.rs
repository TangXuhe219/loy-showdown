//! `panel_content` —— 面板内容组装单点（受击威胁表 / 防御候选解析）。
//!
//! ## 为什么需要这一层（根因）
//!
//! 面板里有两类内容**不是协议事实，而是「由事实派生的呈现结论」**：
//!
//! 1. **受击威胁表**（逐技几回合打死我）——此前只有桌面 `buildThreatTable`
//!    （`desktop/web/packages/desktop-app/src/lib/assistantBattleMirror.ts`）实现，
//!    Android 无对应物 ⇒ 同一功能两端不同在，且新增端必然第三次实现（L1-016 违反）。
//! 2. **防御技能候选解析**（哪些防御技可能挡、减伤多少、排序截断）——此前只有桌面
//!    `resolveDefenseCandidates`（`overlay/OverlayRoot.tsx`）实现；数值算术已在
//!    [`crate::preview`]（三场景变体），但**候选合并 + 排序 + 截断**仍留在 TS。
//!
//! 本模块把这两类**纯派生逻辑**收敛成单点：输入 = 引擎/种子库已算好的事实，
//! 输出 = 可直接渲染的行（含排序与截断结果）。两端只渲染，禁止再排序/截断/合并。
//!
//! ## 边界（L1-001 / L1-016 / L1-018）
//!
//! - 纯逻辑：无 IO、无平台依赖、无全局状态（L2-004 可脱离平台单测）；
//! - **不生产事实**：伤害预览、HP、携带率均由调用方作为输入给进来；
//! - **不产出文案**：返回 [`DefenseLabelKind`] 等机读枚举，本地化由各端资源负责
//!   （L1-007 禁止 core 里硬编码用户可见文案）；
//! - 与 `preview::rank_threat` 的区别：`rank_threat` 是**军师用**的三段威胁分
//!   （KO 风险 / 应对抑制 / 状态控制），本模块的 [`threat_ko_rows`] 是**面板用**的
//!   KO 回合表（按伤害降序取前 4）。两者语义不同，禁止互相替代，也禁止合并成一个。
//!
//! ## 口径来源（移植自桌面现行实现，逐条对齐）
//!
//! - [`threat_ko_rows`]：`assistantBattleMirror.ts::buildThreatTable`；
//! - [`resolve_defense_candidates`]：`OverlayRoot.tsx::resolveDefenseCandidates`。
//!
//! 移植时**保留原实现的边界行为**（含「无候选按无减伤」「未确认只排前 3」
//! 「我方学习面不作已观测」），避免下沉过程中顺手改口径（L1-019）。
//!
//! 合规：✅ 符合 L1-003（推理下沉、UI 只渲染）、L1-016（单一实现）、L1-018（语义真源）、
//! L1-019（未知不猜）、L2-004（可单测）。

use serde::{Deserialize, Serialize};

// ── 受击威胁表（面板用 KO 回合表）──────────────────────────────────────────

/// 单条敌方技能伤害预览（引擎 `battle_preview_skill_damages` 的输出形状）。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreatPreviewItem {
    #[serde(default)]
    pub name: String,
    /// 单次结算化后的总伤害（连击已乘算；引擎口径）。
    #[serde(default)]
    pub damage: i32,
    /// 占受击方**当前** HP 的百分比区间下界（0~100）。
    #[serde(default)]
    pub hp_percent_min: f64,
    /// 占受击方**当前** HP 的百分比区间上界（0~100）。
    #[serde(default)]
    pub hp_percent_max: f64,
}

/// 威胁表行（渲染层只负责排版，不再排序/截断/换单位）。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreatKoRow {
    pub name: String,
    /// 最可能伤害（整数）。
    pub damage: i32,
    /// 绝对伤害下界（已知 HP 时由百分比反算，否则回落 `damage`）。
    pub min: i32,
    /// 绝对伤害上界。
    pub max: i32,
    /// 当前 HP 百分比下界（保留 1 位小数）。
    pub hp_pct_min: f64,
    /// 当前 HP 百分比上界（保留 1 位小数）。
    pub hp_pct_max: f64,
    /// 按最可能伤害估的击杀回合数；HP 未知或伤害为 0 ⇒ `None`（不猜）。
    pub ko_turns: Option<u32>,
}

/// 表内最多保留几行（2026-10-19 用户口径：只列最要紧的 4 条）。
pub const THREAT_KO_ROW_CAP: usize = 4;

/// 逐技威胁（KO 回合）表。
///
/// 口径（与桌面 `buildThreatTable` 逐条一致）：
/// - 过滤：无技能名，或 `damage <= 0 && hp_percent_max <= 0` 的行直接丢弃；
/// - `damage` 取 `max(0, damage)`（引擎负值防御性归零）；
/// - HP 已知（`my_hp > 0`）时 `min/max` 由百分比区间反算绝对值，再与 `damage`
///   取包络（`min = min(abs_min, damage)` / `max = max(abs_max, damage)`），
///   保证「区间一定包含最可能值」；HP 未知时两者都回落 `damage`（不发明区间）；
/// - `ko_turns = ceil(my_hp / damage)`，至少 1；HP 未知或伤害为 0 ⇒ `None`；
/// - 按 `damage` 降序（稳定排序，同值保持入参序），截断 [`THREAT_KO_ROW_CAP`] 行。
pub fn threat_ko_rows(items: &[ThreatPreviewItem], my_hp: Option<i32>) -> Vec<ThreatKoRow> {
    let known_hp = matches!(my_hp, Some(hp) if hp > 0);
    let hp = my_hp.unwrap_or(0);
    let mut rows: Vec<ThreatKoRow> = items
        .iter()
        .filter(|it| {
            !it.name.trim().is_empty() && (it.damage > 0 || it.hp_percent_max > 0.0)
        })
        .map(|it| {
            let damage = it.damage.max(0);
            let (abs_min, abs_max) = if known_hp {
                let to_abs = |pct: f64| -> i32 { (pct / 100.0 * f64::from(hp)).round() as i32 };
                (to_abs(it.hp_percent_min), to_abs(it.hp_percent_max))
            } else {
                (damage, damage)
            };
            ThreatKoRow {
                name: it.name.trim().to_string(),
                damage,
                min: abs_min.min(damage),
                max: abs_max.max(damage),
                hp_pct_min: round1(it.hp_percent_min),
                hp_pct_max: round1(it.hp_percent_max),
                ko_turns: if damage > 0 && known_hp {
                    // 整数向上取整（不用 floating point，避免 0.999 截断）；至少 1 回合。
                    let hp = hp.max(1);
                    let dmg = damage.max(1);
                    Some((((hp - 1) / dmg) + 1).max(1) as u32)
                } else {
                    None
                },
            }
        })
        .collect();
    // 稳定排序：同伤害保持引擎给出的技能序（技能槽序），避免两端行序漂移。
    rows.sort_by(|a, b| b.damage.cmp(&a.damage));
    rows.truncate(THREAT_KO_ROW_CAP);
    rows
}

// ── 防御候选解析 ────────────────────────────────────────────────────────────

/// 技能面来源（与 `panel_truth::SkillFaceKind` / 桌面 `skillset.source` 同语义）。
///
/// 用字符串解析而非 serde 枚举：跨语言传入的是协议名（`protocol` / `observed` /
/// `engine` / `assumed`），未知值必须**降级为 None 而不是解析失败**（L1-019：
/// 不认识 ≠ 报错丢整块，未知要能显式表达）。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SkillFaceSource {
    /// 协议 `0x131a` 池 / `state.f12` 逐槽携带面。
    Protocol,
    /// 本局技能栏视觉/横幅已观测。
    Observed,
    /// 引擎带入配置（我方配置预填）。
    Engine,
    /// 图鉴学习面 = 推测面（桌面 `learnset`）。
    Learnset,
    /// PVP 使用率补位 = 推测面（桌面 `usage`）。
    Usage,
    /// 用户导入的配置（未在本局观测，不作已观测，桌面 `imported`）。
    Imported,
    /// 来源未知/缺省。
    #[default]
    None,
}

impl SkillFaceSource {
    /// 解析桌面 `FocusSkillSource` 的七个取值；未知值降级为 [`Self::None`]
    /// （L1-019：不认识 ≠ 丢弃整块，未知要能显式表达）。
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "protocol" => Self::Protocol,
            "observed" => Self::Observed,
            "engine" => Self::Engine,
            "learnset" => Self::Learnset,
            "usage" => Self::Usage,
            "imported" => Self::Imported,
            // 兼容概览口径的别名（`assumed` = 任何推测面）。
            "assumed" => Self::Learnset,
            _ => Self::None,
        }
    }

    /// 该来源是否属于「本局实际携带」（可用于 exact 判定与「已观测」角标）。
    fn is_known_pool(self) -> bool {
        matches!(self, Self::Protocol | Self::Observed | Self::Engine)
    }
}

/// 应对（反击）语义：听桥 = 与被应对技能同威力；硬门 = 固定威力。
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CounterKind {
    SamePower,
    Fixed,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CounterProfile {
    pub kind: CounterKind,
    /// `kind = fixed` 时的固定威力（硬门 90）；`same_power` 时忽略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<i32>,
}

/// 候选防御技输入（种子库候选表 / 实际携带面共用形状）。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefenseCandidateInput {
    pub name: String,
    /// 技能类别（`defense` / `attack` / `status` / 物理魔法等原始类别）；
    /// 本模块只按 `defense` 过滤，其余原样透传。
    #[serde(default)]
    pub category: String,
    /// 属性（用于图标/样式，不参与排序）。
    #[serde(default, rename = "type")]
    pub type_name: String,
    /// 减伤比例 0~1（0.7 = 减伤 70%）。
    #[serde(default)]
    pub reduction: f64,
    #[serde(default)]
    pub counter: Option<CounterProfile>,
    /// PVP 携带计数（0 = 无参考样本）。
    #[serde(default)]
    pub count: i64,
    /// 携带率 0~1（0 = 无样本）。
    #[serde(default)]
    pub share: f64,
}

/// 解析后的防御候选（渲染层只按序排版 + 画角标）。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedDefenseCandidate {
    pub name: String,
    #[serde(rename = "type")]
    pub type_name: String,
    pub reduction: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub counter: Option<CounterProfile>,
    pub count: i64,
    pub share: f64,
    /// 协议/视觉已观测实际携带。
    pub observed: bool,
    /// 我方配置预填（引擎带入，尚未被协议确认）。
    pub prefill: bool,
}

/// 候选表标题的**机读**种类（本地化由各端资源负责，禁止 core 出中文）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DefenseLabelKind {
    /// 实际携带（已确认）。
    ActualConfirmed,
    /// 未携带防御技能（已确认）。
    ActualEmpty,
    /// 我方配置预填（待实测）。
    PrefillPending,
    /// 预填未携带防御技（待实测）。
    PrefillEmpty,
    /// 已观测 + 携带率候选。
    ObservedPlusPrior,
    /// 预填 + 携带率候选。
    PrefillPlusPrior,
    /// 我方学习面参考（替补 · 未观测）。
    LearnsetReference,
    /// PVP 携带率参考（对手未知）。
    PriorOnly,
}

/// 解析结果。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefenseResolution {
    pub candidates: Vec<ResolvedDefenseCandidate>,
    /// 是否「已知实际携带」：true 时不得再混入携带率候选（L1-019 不许猜）。
    pub exact: bool,
    pub label: DefenseLabelKind,
}

/// 未确认实际携带时的候选上限（2026-10-19 用户口径：只排大概率前 3）。
pub const DEFENSE_PRIOR_CAP: usize = 3;

/// 解析对侧可能使用的防御技能。
///
/// ## 口径（与桌面 `resolveDefenseCandidates` 逐条一致）
///
/// - `known_pool = protocol | observed | engine`：只有这三类来源可作「实际携带」；
///   图鉴学习面（`assumed`）**不得**标「已观测」（L1-019）。
/// - `exact = protocol | observed | (assume_exact && engine)`：
///   - `exact = true` ⇒ 只返回实际携带的防御技，不混入携带率候选；
///   - 我方（`engine` + `assume_exact`）走 exact，但角标是「预填」而非「已观测」。
/// - 非 exact ⇒ 实际携带（置顶）∪ 携带率候选（按名去重），排序键依次为
///   `observed/prefill 优先` → `share` 降序 → `reduction` 降序，截断
///   [`DEFENSE_PRIOR_CAP`] 条。
/// - 无论哪条路径，都**只保留 `category == "defense"`** 的技能（实际携带侧过滤；
///   候选表由生成器保证已是防御技，但这里仍按同一条件过滤，防上游漂移）。
pub fn resolve_defense_candidates(
    source: SkillFaceSource,
    actual: &[DefenseCandidateInput],
    pool: &[DefenseCandidateInput],
    assume_exact: bool,
) -> DefenseResolution {
    let actual_rows: Vec<ResolvedDefenseCandidate> = if source.is_known_pool() {
        actual
            .iter()
            .filter(|sk| is_defense_skill(sk))
            .map(|sk| ResolvedDefenseCandidate {
                name: sk.name.clone(),
                type_name: sk.type_name.clone(),
                reduction: sk.reduction,
                counter: sk.counter,
                count: 0,
                share: 0.0,
                observed: source != SkillFaceSource::Engine,
                prefill: source == SkillFaceSource::Engine,
            })
            .collect()
    } else {
        Vec::new()
    };

    let exact = matches!(
        source,
        SkillFaceSource::Protocol | SkillFaceSource::Observed
    ) || (assume_exact && source == SkillFaceSource::Engine);

    if exact {
        let prefill_only = source == SkillFaceSource::Engine;
        let label = if actual_rows.is_empty() {
            if prefill_only {
                DefenseLabelKind::PrefillEmpty
            } else {
                DefenseLabelKind::ActualEmpty
            }
        } else if prefill_only {
            DefenseLabelKind::PrefillPending
        } else {
            DefenseLabelKind::ActualConfirmed
        };
        return DefenseResolution { candidates: actual_rows, exact: true, label };
    }

    let mut merged: Vec<ResolvedDefenseCandidate> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for row in actual_rows.iter().cloned() {
        if !seen.iter().any(|n| n == &row.name) {
            seen.push(row.name.clone());
            merged.push(row);
        }
    }
    for cand in pool.iter().filter(|sk| is_defense_skill(sk)) {
        if seen.iter().any(|n| n == &cand.name) {
            continue;
        }
        seen.push(cand.name.clone());
        merged.push(ResolvedDefenseCandidate {
            name: cand.name.clone(),
            type_name: cand.type_name.clone(),
            reduction: cand.reduction,
            counter: cand.counter,
            count: cand.count,
            share: cand.share,
            observed: false,
            prefill: false,
        });
    }
    merged.sort_by(|a, b| {
        let at = u8::from(!(a.observed || a.prefill));
        let bt = u8::from(!(b.observed || b.prefill));
        at.cmp(&bt)
            .then_with(|| b.share.partial_cmp(&a.share).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| {
                b.reduction
                    .partial_cmp(&a.reduction)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });
    merged.truncate(DEFENSE_PRIOR_CAP);

    // 走到这里的实际携带行只可能来自 `engine`（prefill）——`protocol` / `observed`
    // 在上面的 exact 分支已返回。故 `ObservedPlusPrior` 在当前来源语义下不可达：
    // 桌面同名分支（`actual.some(c => c.observed)`）也是死代码，此处保留枚举值只为
    // 不删既有 UI 文案键，**不把它当可达路径**（L1-019 不虚构状态）。
    let label = if !actual_rows.is_empty() {
        DefenseLabelKind::PrefillPlusPrior
    } else if assume_exact {
        DefenseLabelKind::LearnsetReference
    } else {
        DefenseLabelKind::PriorOnly
    };
    DefenseResolution { candidates: merged, exact: false, label }
}

fn is_defense_skill(sk: &DefenseCandidateInput) -> bool {
    sk.category.trim().eq_ignore_ascii_case("defense") && !sk.name.trim().is_empty()
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(name: &str, damage: i32, min: f64, max: f64) -> ThreatPreviewItem {
        ThreatPreviewItem {
            name: name.to_string(),
            damage,
            hp_percent_min: min,
            hp_percent_max: max,
        }
    }

    // ── threat_ko_rows ──

    #[test]
    fn threat_rows_convert_percent_to_absolute_with_known_hp() {
        // 桌面口径：已知 HP ⇒ 百分比反算绝对值，并与 damage 取包络。
        let rows = threat_ko_rows(&[item("撞击", 100, 20.0, 30.0)], Some(400));
        assert_eq!(rows.len(), 1);
        let r = &rows[0];
        assert_eq!(r.damage, 100);
        assert_eq!(r.hp_pct_min, 20.0);
        assert_eq!(r.hp_pct_max, 30.0);
        // abs_min = 80, abs_max = 120 ⇒ min = min(80,100)=80 / max = max(120,100)=120
        assert_eq!(r.min, 80);
        assert_eq!(r.max, 120);
        // ceil(400/100) = 4
        assert_eq!(r.ko_turns, Some(4));
    }

    #[test]
    fn threat_rows_without_hp_do_not_invent_range_or_ko_turns() {
        // HP 未知（L1-019）：区间回落 damage，KO 回合必须 None，不得猜 1。
        let rows = threat_ko_rows(&[item("撞击", 100, 20.0, 30.0)], None);
        let r = &rows[0];
        assert_eq!(r.min, 100);
        assert_eq!(r.max, 100);
        assert_eq!(r.ko_turns, None);
        // 百分比是引擎给的，仍原样透出（不是本模块算的）。
        assert_eq!(r.hp_pct_min, 20.0);
    }

    #[test]
    fn threat_rows_filter_empty_and_zero_damage() {
        let rows = threat_ko_rows(
            &[
                item("", 100, 10.0, 10.0),
                item("零伤害", 0, 0.0, 0.0),
                item("只有百分比", 0, 0.0, 12.5),
                item("正常", 50, 5.0, 5.0),
            ],
            Some(200),
        );
        let names: Vec<&str> = rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["正常", "只有百分比"]);
    }

    #[test]
    fn threat_rows_sort_by_damage_desc_and_cap_at_four() {
        let rows = threat_ko_rows(
            &[
                item("A", 10, 1.0, 1.0),
                item("B", 50, 5.0, 5.0),
                item("C", 30, 3.0, 3.0),
                item("D", 20, 2.0, 2.0),
                item("E", 40, 4.0, 4.0),
            ],
            Some(100),
        );
        let names: Vec<&str> = rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["B", "E", "C", "D"], "按伤害降序取前 4");
    }

    #[test]
    fn threat_rows_ko_turns_never_below_one() {
        // 伤害超过满血 ⇒ 仍算 1 回合（不出现 0）。
        let rows = threat_ko_rows(&[item("秒杀", 999, 100.0, 100.0)], Some(10));
        assert_eq!(rows[0].ko_turns, Some(1));
    }

    // ── resolve_defense_candidates ──

    fn defense(name: &str, reduction: f64, share: f64, count: i64) -> DefenseCandidateInput {
        DefenseCandidateInput {
            name: name.to_string(),
            category: "defense".to_string(),
            type_name: "水".to_string(),
            reduction,
            counter: None,
            count,
            share,
        }
    }

    #[test]
    fn exact_protocol_returns_only_actual_and_confirms() {
        let actual = vec![defense("硬化", 0.35, 0.0, 0), defense("攻击技", 0.0, 0.0, 0)];
        // 把第二个改成非防御类别，验证过滤
        let mut actual = actual;
        actual[1].category = "attack".to_string();
        let pool = vec![defense("听桥", 0.5, 0.9, 900)];
        let r = resolve_defense_candidates(
            SkillFaceSource::Protocol,
            &actual,
            &pool,
            false,
        );
        assert!(r.exact);
        assert_eq!(r.label, DefenseLabelKind::ActualConfirmed);
        assert_eq!(r.candidates.len(), 1);
        assert_eq!(r.candidates[0].name, "硬化");
        assert!(r.candidates[0].observed);
        assert!(!r.candidates[0].prefill);
    }

    #[test]
    fn exact_protocol_without_defense_skill_reports_actual_empty() {
        let attack = DefenseCandidateInput {
            name: "撞击".into(),
            category: "attack".into(),
            ..Default::default()
        };
        let r = resolve_defense_candidates(
            SkillFaceSource::Protocol,
            &[attack],
            &[defense("听桥", 0.5, 0.9, 900)],
            false,
        );
        assert!(r.exact);
        assert!(r.candidates.is_empty(), "exact 时不得混入携带率候选");
        assert_eq!(r.label, DefenseLabelKind::ActualEmpty);
    }

    #[test]
    fn engine_prefill_is_marked_prefill_not_observed() {
        let r = resolve_defense_candidates(
            SkillFaceSource::Engine,
            &[defense("硬化", 0.35, 0.0, 0)],
            &[],
            true,
        );
        assert!(r.exact);
        assert_eq!(r.label, DefenseLabelKind::PrefillPending);
        assert!(r.candidates[0].prefill);
        assert!(!r.candidates[0].observed);
    }

    #[test]
    fn engine_prefill_without_defense_skill_reports_prefill_empty() {
        let r = resolve_defense_candidates(SkillFaceSource::Engine, &[], &[], true);
        assert!(r.exact);
        assert_eq!(r.label, DefenseLabelKind::PrefillEmpty);
    }

    #[test]
    fn unconfirmed_merges_prior_and_caps_at_three() {
        let actual = vec![defense("已观测", 0.2, 0.0, 0)];
        let pool = vec![
            defense("A", 0.9, 0.1, 10),
            defense("B", 0.8, 0.7, 70),
            defense("C", 0.7, 0.5, 50),
            defense("D", 0.6, 0.3, 30),
        ];
        let r = resolve_defense_candidates(
            SkillFaceSource::Learnset,
            &actual,
            &pool,
            false,
        );
        assert!(!r.exact);
        assert_eq!(r.label, DefenseLabelKind::PriorOnly, "推测面不得自称已观测");
        let names: Vec<&str> = r.candidates.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["B", "C", "D"], "按 share 降序取前 3");
    }

    /// `engine` 来源但未 `assume_exact`：预填行置顶 + 携带率候选补足，标签可区分。
    #[test]
    fn engine_prefill_without_assume_exact_merges_with_prior() {
        let prefill = defense("预填防御", 0.1, 0.0, 0);
        let r = resolve_defense_candidates(
            SkillFaceSource::Engine,
            std::slice::from_ref(&prefill),
            &[defense("高携带", 0.9, 0.8, 80)],
            false,
        );
        assert!(!r.exact, "未 assume_exact 时不得自称已确认");
        assert_eq!(r.label, DefenseLabelKind::PrefillPlusPrior);
        let names: Vec<&str> = r.candidates.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["预填防御", "高携带"], "预填行排在最前");
        assert!(r.candidates[0].prefill);
        assert!(!r.candidates[1].prefill);
    }

    /// 同名去重：实际携带（预填）优先，携带率候选不得把它顶成「按样本排序」。
    #[test]
    fn duplicate_names_keep_the_actual_row_first() {
        let r = resolve_defense_candidates(
            SkillFaceSource::Engine,
            &[defense("硬化", 0.35, 0.0, 0)],
            &[defense("硬化", 0.35, 0.9, 900)],
            false,
        );
        assert_eq!(r.candidates.len(), 1, "同名只保留一行");
        assert_eq!(r.candidates[0].share, 0.0, "保留实际携带行（无样本）");
        assert!(r.candidates[0].prefill);
    }

    #[test]
    fn label_kinds_serialize_as_machine_codes() {
        let json = serde_json::to_string(&DefenseLabelKind::ObservedPlusPrior).unwrap();
        assert_eq!(json, "\"observed_plus_prior\"");
    }
}
