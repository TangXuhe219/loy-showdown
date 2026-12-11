//! 剧本骨架语义层（ADR-466 D6/D7 · S3 批1）：goal→Φ/T 投影 + 指纹冷启动先验。
//!
//! 实际实现效果：
//! - [GamescriptLibraryTable]：`include_str!` 内嵌挖掘库与 goal 词表两份生成资产
//!   （`assets/seed_data/gamescript_library.json` / `gamescript_goal_vocab.json`，
//!   单源共享——禁在本模块再造第二份词表类型，L1-016），OnceLock 懒解析；
//!   **资产经 `build.rs` 进 `OUT_DIR`**：私有树有资产 ⇒ 原样内嵌；公开树无
//!   `assets/`（不在 `sync_public.py` 的 CODE_DIRS）⇒ 空表 stub + [assets_available]
//!   返回 false（用户 2026-12-12 拍板「公开仓 V1 不给资产 + 开关降级」）。stub 下
//!   冷启动零种子、[project_steps] 对任何 goal 显式 `Err`——降级显式，禁猜（L1-019）；
//! - [project_steps]：goal 序列 → Φ/T 段投影（查词表 `phi` 字段，对表 SSOT）；
//!   goal 不在词表 / phi 缺失 / 码解析失败 → `Err(ProjectionError)`（禁猜，L1-019）；
//!   **里程碑粒度口径：连续同 `(template, phase)` 段保留不合并**——骨架假设的相位
//!   推进以「宏步完成」为里程碑（`Hypothesis::advance` 每批一格），合并会吞掉
//!   该粒度，故登记为有意不合并（D6 语义层口径）；
//! - [cold_start_seeds]：阵容指纹 → 冷启动种子（authored 命中 score=1.0；mined
//!   变体按 support/freq 折算；**双源并存不去重**——D7 合流；先验非真值，后验逐
//!   回合被观测修正，L1-020）；
//! - POV 绝对术语：executor=剧本执行方 / opponent=对手方（禁「我/敌」相对词）。
//!
//! 边界（ADR-138 AD-8 同款）：本模块无落盘、无全局可变状态（OnceLock 只缓存
//! 内嵌只读资产）；词表/库 JSON 为生成物，禁手改。

use std::sync::OnceLock;

use serde::Deserialize;

use battle_core::gamescript::{GoalEntry, GoalVocabFile};

use super::primitive::{PhasePrimitive, PhaseSegment, TemplateKind};

/// 内嵌挖掘库（`assets/seed_data/gamescript_library.json`；schema `gamescript_library/v1`）。
/// 路径指向 `build.rs` 落盘副本（有资产=原件，无资产=空表 stub）。
const LIBRARY_JSON: &str = include_str!(concat!(env!("OUT_DIR"), "/gamescript_library.json"));
/// 内嵌 goal 词表（`assets/seed_data/gamescript_goal_vocab.json`；对表 SSOT = phi 字段）。
const VOCAB_JSON: &str = include_str!(concat!(env!("OUT_DIR"), "/gamescript_goal_vocab.json"));

/// 构建期是否嵌入了真实资产（`build.rs` 置 `GAMESCRIPT_ASSETS=full|stub`）。
///
/// false = 公开仓树（无 `assets/`）：冷启动零种子 / 投影全 Err 是**显式降级**，
/// 不是 bug。消费方若需区分「无剧本库」与「有库但没命中」，看此值（L1-019）。
pub fn assets_available() -> bool {
    env!("GAMESCRIPT_ASSETS") == "full"
}

// ─────────────────────────────────────────────────────────────────────────────
// 内嵌资产表（OnceLock 懒解析）
// ─────────────────────────────────────────────────────────────────────────────

/// 挖掘库 + 词表的内嵌只读表。生产走 [GamescriptLibraryTable::embedded]；
/// 测试/工具可用 [GamescriptLibraryTable::from_strs] 装载同 schema 的字面量夹具。
pub struct GamescriptLibraryTable {
    library: MinedLibrary,
    vocab: GoalVocabFile,
}

static EMBEDDED: OnceLock<GamescriptLibraryTable> = OnceLock::new();

impl GamescriptLibraryTable {
    /// 内嵌资产单例（解析失败 = 生成资产与代码 schema 漂移，panic 属预期契约——
    /// ADR-463 同口径：两份产物报错显式优于静默错读）。
    pub fn embedded() -> &'static Self {
        EMBEDDED.get_or_init(|| {
            Self::from_strs(LIBRARY_JSON, VOCAB_JSON)
                .expect("内嵌剧本库/词表解析失败：生成资产与反序列化 schema 漂移（禁手改 JSON，修 schema）")
        })
    }

    /// 从字符串装载（同 schema；测试夹具 / 离线工具复用）。
    pub fn from_strs(library_json: &str, vocab_json: &str) -> Result<Self, serde_json::Error> {
        let library: MinedLibrary = serde_json::from_str(library_json)?;
        let vocab: GoalVocabFile = serde_json::from_str(vocab_json)?;
        Ok(Self { library, vocab })
    }

    /// goal 词表（复用 battle-core 类型，单源禁复制）。
    pub fn vocab(&self) -> &[GoalEntry] {
        &self.vocab.goals
    }

    /// 词表版本（随种子透传，词表漂移可溯源——ADR-466 §4）。
    pub fn vocab_version(&self) -> &str {
        &self.vocab.vocab_version
    }

    /// 指纹查条目：升序多重集**精确相等**（查询侧顺序任意，内部排序后比对；
    /// 长度不同必不匹配）。库侧 fingerprint 由生成器保证升序（fingerprint_def）。
    pub fn fingerprint_entry(&self, fingerprint: &[i64]) -> Option<&LibraryEntry> {
        let mut query = fingerprint.to_vec();
        query.sort_unstable();
        self.library
            .entries
            .iter()
            .find(|e| e.fingerprint.as_slice() == query.as_slice())
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 挖掘库（mined 侧）反序列化形态（serde 宽松：可缺字段显式默认，未知字段忽略）
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
pub struct MinedLibrary {
    #[serde(default)]
    pub entries: Vec<LibraryEntry>,
    #[serde(default)]
    pub vocab_version: String,
}

/// 库条目：`fingerprint`（六槽 confId 升序多重集）+ 变体集 + 溯源。
#[derive(Debug, Clone, Deserialize)]
pub struct LibraryEntry {
    pub fingerprint: Vec<i64>,
    #[serde(default)]
    pub variants: Vec<LibraryVariant>,
    #[serde(default)]
    pub provenance: String,
    #[serde(default)]
    pub vocab_version: String,
    /// 指纹内样本 <2 ⇒ 无统计结论（authored 补洞位，ADR-464 第四轮）；种子降权 ×0.5。
    #[serde(default)]
    pub sample_insufficient: bool,
    /// 指纹内样本总数（变体 support 之和）。
    #[serde(default)]
    pub support: u64,
    #[serde(default)]
    pub unresolved_conf: serde_json::Value,
}

/// 变体：goal 序列为聚合键（概率性非死剧本）；`steps` = 代表实例（截前 8 步）。
#[derive(Debug, Clone, Deserialize)]
pub struct LibraryVariant {
    #[serde(default)]
    pub goal_seq: String,
    #[serde(default)]
    pub steps: Vec<MinedStep>,
    /// 变体占比（百分比，100 = 该指纹内唯一）。
    #[serde(default)]
    pub freq: f64,
    /// 聚入该变体的样本数（评分粒度 = 变体级，freq 同级）。
    #[serde(default)]
    pub support: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MinedStep {
    pub goal: String,
    /// 身份引用（464 D2 禁槽位下标）；挖掘产物允许 null（归属未定 ⇒ 槽位解析显式跳过）。
    #[serde(default)]
    pub member: Option<StepMember>,
    #[serde(default)]
    pub actions: Vec<StepAction>,
}

/// 成员身份（family_id + form_id；与 [OpponentSlot] 精确匹配）。
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct StepMember {
    pub family_id: u64,
    pub form_id: u64,
}

/// 步动作：`{type, ref}` 三形态——skill→技能 id / item→道具名 /
/// switch_in→成员身份（464 `team_gamescript/v1` 同构）。`ref` 可缺席
/// （挖掘产物的 switch_in 只含 type）；需要 ref 的消费方遇 None 显式处理（L1-019）。
#[derive(Debug, Clone, Deserialize)]
pub struct StepAction {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(rename = "ref", default)]
    pub action_ref: Option<StepActionRef>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum StepActionRef {
    /// skill：技能 id。
    Skill(u64),
    /// item：道具名（道具不进 A 字母表，D6-补①；只作谓词层语义）。
    Item(String),
    /// switch_in：换入成员身份。
    Member { family_id: u64, form_id: u64 },
}

// ─────────────────────────────────────────────────────────────────────────────
// authored 骨架（`assets/seed_data/gamescript_authored_v1.json` 形态；
// 真实文件由 ADR-464 侧任务产出，本批只用内联 fixture 测试）
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
pub struct AuthoredSkeleton {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub provenance: String,
    pub vocab_version: String,
    #[serde(default)]
    pub fingerprint: Vec<i64>,
    #[serde(default)]
    pub steps: Vec<AuthoredStep>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AuthoredStep {
    pub goal: String,
    #[serde(default)]
    pub member: Option<StepMember>,
    #[serde(default)]
    pub actions: Vec<AuthoredAction>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AuthoredAction {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(rename = "ref", default)]
    pub action_ref: Option<StepActionRef>,
}

// ─────────────────────────────────────────────────────────────────────────────
// goal → Φ/T 投影（对表 SSOT = 词表 phi 字段）
// ─────────────────────────────────────────────────────────────────────────────

/// 投影失败（goal 不在词表 / phi 缺失 / 码解析失败；携带 goal id 与原因——禁猜，L1-019）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectionError {
    pub goal: String,
    pub reason: String,
}

impl std::fmt::Display for ProjectionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "goal「{}」投影失败: {}", self.goal, self.reason)
    }
}

impl std::error::Error for ProjectionError {}

/// 模板码（"T1".."T7"）→ [TemplateKind]（from_code 辅助放本模块，primitive.rs 禁改）。
pub fn template_from_code(code: &str) -> Option<TemplateKind> {
    let n: usize = code.trim().strip_prefix('T')?.parse().ok()?;
    TemplateKind::ALL.get(n.checked_sub(1)?).copied()
}

/// 阶段原语码（"Φ1".."Φ10"）→ [PhasePrimitive]。
pub fn phase_from_code(code: &str) -> Option<PhasePrimitive> {
    let n: usize = code.trim().strip_prefix('Φ')?.parse().ok()?;
    PhasePrimitive::ALL.get(n.checked_sub(1)?).copied()
}

/// goal 序列 → Φ/T 段投影（每 goal 一段；连续同段保留不合并——里程碑粒度）。
pub fn project_steps(
    goal_ids: &[&str],
    vocab: &[GoalEntry],
) -> Result<Vec<PhaseSegment>, ProjectionError> {
    project_steps_inner(goal_ids, vocab).map(|(segments, _)| segments)
}

/// 投影 + 近似标记透传：`approximation = 任一 goal 的 phi.approximation`（L1-019）。
fn project_steps_inner(
    goal_ids: &[&str],
    vocab: &[GoalEntry],
) -> Result<(Vec<PhaseSegment>, bool), ProjectionError> {
    let mut segments = Vec::with_capacity(goal_ids.len());
    let mut approximation = false;
    for id in goal_ids {
        let entry = vocab
            .iter()
            .find(|g| g.id == *id)
            .ok_or_else(|| ProjectionError {
                goal: (*id).to_string(),
                reason: "词表无此 goal".to_string(),
            })?;
        let phi = entry.phi.as_ref().ok_or_else(|| ProjectionError {
            goal: (*id).to_string(),
            reason: "词条缺 phi 投影（词表旧版/未对表，显式缺口）".to_string(),
        })?;
        let template = template_from_code(&phi.template).ok_or_else(|| ProjectionError {
            goal: (*id).to_string(),
            reason: format!("template 码解析失败: {}", phi.template),
        })?;
        let phase = phase_from_code(&phi.primitive).ok_or_else(|| ProjectionError {
            goal: (*id).to_string(),
            reason: format!("primitive 码解析失败: {}", phi.primitive),
        })?;
        approximation |= phi.approximation;
        segments.push(PhaseSegment { source: template, phase });
    }
    Ok((segments, approximation))
}

// ─────────────────────────────────────────────────────────────────────────────
// 冷启动种子（D7：authored + mined 合流；先验非真值，L1-020）
// ─────────────────────────────────────────────────────────────────────────────

/// 冷启动种子（生成器 E-1 注入的语义假设原料）。
#[derive(Debug, Clone, PartialEq)]
pub struct SkeletonSeed {
    pub label: String,
    pub fingerprint: Vec<i64>,
    pub provenance: String,
    pub vocab_version: String,
    pub goal_seq: String,
    pub score: f64,
    pub segments: Vec<PhaseSegment>,
    pub lead_slot: Option<usize>,
    pub switch_order: Vec<usize>,
    /// 任一 goal 的 phi 投影为近似 ⇒ true（透传，禁静默当精确，L1-019）。
    pub approximation: bool,
}

/// 对手可见阵容的槽位视图（调用方从开局公开状态构造；slot = 阵容槽下标，0 起）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpponentSlot {
    pub family_id: u64,
    pub form_id: u64,
    pub slot: usize,
}

/// 指纹冷启动种子（内嵌资产表版）。
///
/// - authored 命中（fingerprint 精确相等）→ score = 1.0；
/// - mined 库命中 → 每变体一条 seed，score = min(1, support/3) × (freq/100).clamp(0.3, 1)
///   ×（sample_insufficient 再 ×0.5——样本不足仍收录，后验逐回合修正，D7）；
/// - authored 与 mined 并存不去重；按 score 降序截 `max_seeds`；
/// - **投影失败的骨架（goal 缺 phi/词表外）不收录**——显式缺口，需审计时对同一
///   goal 序列单独调 [project_steps] 可取得 Err 明细；
/// - 空指纹（开局无可见阵容）显式返回空集。
pub fn cold_start_seeds(
    fingerprint: &[i64],
    authored: &[AuthoredSkeleton],
    opponent_slots: &[OpponentSlot],
    max_seeds: usize,
) -> Vec<SkeletonSeed> {
    if fingerprint.is_empty() {
        return Vec::new();
    }
    let table = GamescriptLibraryTable::embedded();
    cold_start_seeds_inner(fingerprint, authored, opponent_slots, max_seeds, &table)
}

/// 可注入资产表的装配核（测试夹具 / 离线工具复用；口径见 [cold_start_seeds]）。
pub fn cold_start_seeds_inner(
    fingerprint: &[i64],
    authored: &[AuthoredSkeleton],
    opponent_slots: &[OpponentSlot],
    max_seeds: usize,
    table: &GamescriptLibraryTable,
) -> Vec<SkeletonSeed> {
    let vocab = table.vocab();
    let mut seeds: Vec<SkeletonSeed> = Vec::new();

    // authored 源（score = 1.0；provenance 缺省按 authored 记——464 写入格式必带）
    for sk in authored {
        let mut query = fingerprint.to_vec();
        query.sort_unstable();
        let mut sk_fp = sk.fingerprint.clone();
        sk_fp.sort_unstable();
        if sk_fp != query {
            continue;
        }
        let goal_ids: Vec<&str> = sk.steps.iter().map(|s| s.goal.as_str()).collect();
        let (segments, approximation) = match project_steps_inner(&goal_ids, vocab) {
            Ok(v) => v,
            Err(_) => continue, // 投影失败不收录（模块头/函数注释登记的显式缺口）
        };
        let (lead_slot, switch_order) = resolve_slots(
            sk.steps.iter().map(|s| s.member.as_ref()).collect::<Vec<_>>().as_slice(),
            opponent_slots,
        );
        seeds.push(SkeletonSeed {
            label: sk.name.clone(),
            fingerprint: sk_fp,
            provenance: if sk.provenance.is_empty() {
                "authored".to_string()
            } else {
                sk.provenance.clone()
            },
            vocab_version: sk.vocab_version.clone(),
            goal_seq: if sk.steps.is_empty() {
                String::new()
            } else {
                goal_ids.join("->")
            },
            score: 1.0,
            segments,
            lead_slot,
            switch_order,
            approximation,
        });
    }

    // mined 源（每变体一条；support/freq 折算 + 样本不足降权）
    if let Some(entry) = table.fingerprint_entry(fingerprint) {
        for v in &entry.variants {
            // 投影键 = goal_seq（变体聚合键）；steps 为代表实例（goal 序列同键），
            // 仅当 goal_seq 缺失时回退 steps 的 goal 顺序（禁猜原则下的显式回退）。
            let seq_from_goal_seq: Vec<&str> =
                v.goal_seq.split("->").filter(|g| !g.is_empty()).collect();
            let seq_for_project: Vec<&str> = if seq_from_goal_seq.is_empty() {
                v.steps.iter().map(|s| s.goal.as_str()).collect()
            } else {
                seq_from_goal_seq
            };
            if seq_for_project.is_empty() {
                continue; // 无 goal 序列可投影（显式跳过，不猜）
            }
            let (segments, approximation) = match project_steps_inner(&seq_for_project, vocab) {
                Ok(v) => v,
                Err(_) => continue, // 词表漂移下的显式缺口（词表删改后重跑挖掘，ADR-466 §4）
            };
            let mut score =
                (v.support as f64 / 3.0).min(1.0) * (v.freq / 100.0).clamp(0.3, 1.0);
            if entry.sample_insufficient {
                score *= 0.5;
            }
            let (lead_slot, switch_order) = resolve_slots(
                v.steps.iter().map(|s| s.member.as_ref()).collect::<Vec<_>>().as_slice(),
                opponent_slots,
            );
            let seq_label = seq_for_project.join("->");
            seeds.push(SkeletonSeed {
                label: if v.goal_seq.is_empty() { seq_label.clone() } else { v.goal_seq.clone() },
                fingerprint: entry.fingerprint.clone(),
                provenance: if entry.provenance.is_empty() {
                    "mined".to_string()
                } else {
                    entry.provenance.clone()
                },
                vocab_version: if entry.vocab_version.is_empty() {
                    table.vocab_version().to_string()
                } else {
                    entry.vocab_version.clone()
                },
                goal_seq: if v.goal_seq.is_empty() { seq_label } else { v.goal_seq.clone() },
                score,
                segments,
                lead_slot,
                switch_order,
                approximation,
            });
        }
    }

    // score 降序截断（stable：同分 authored 先于 mined——合流登记序）
    seeds.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    seeds.truncate(max_seeds);
    seeds
}

/// member→槽位解析：第一个出现的 member 决定 `lead_slot`（查不到 ⇒ None，显式）；
/// 其后每个**新** member 的槽按出现顺序进 `switch_order`（查不到不入；重复出现不计）。
fn resolve_slots(members: &[Option<&StepMember>], slots: &[OpponentSlot]) -> (Option<usize>, Vec<usize>) {
    let lookup = |m: &StepMember| {
        slots
            .iter()
            .find(|s| s.family_id == m.family_id && s.form_id == m.form_id)
            .map(|s| s.slot)
    };
    let mut lead_slot = None;
    let mut switch_order = Vec::new();
    let mut seen: Vec<(u64, u64)> = Vec::new();
    let mut first = true;
    for m in members.iter().flatten() {
        let key = (m.family_id, m.form_id);
        if first {
            first = false;
            seen.push(key);
            lead_slot = lookup(m); // 查不到 ⇒ None（显式缺口，不猜）
            continue;
        }
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        if let Some(slot) = lookup(m) {
            switch_order.push(slot);
        }
    }
    (lead_slot, switch_order)
}

// ─────────────────────────────────────────────────────────────────────────────
// 测试（内联 JSON fixture + 内嵌真实资产）
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 真实挖掘库里的指纹（support=1 / sample_insufficient=true / 单变体 freq=100）。
    const FP_MINED: [i64; 6] = [3123, 3269, 3296, 3343, 3457, 3532];

    /// 真实资产用例的显式跳过（公开树 stub 模式：`assets/` 不随公开仓，
    /// 本文件真实数据断言无处可依；私有树恒 full，不应出现跳过行）。
    fn real_assets_or_skip() -> bool {
        if !assets_available() {
            eprintln!(
                "[stub-assets] 公开树无剧本域内嵌资产（GAMESCRIPT_ASSETS=stub）——本测依赖真实库/词表，显式跳过"
            );
            return false;
        }
        true
    }

    #[test]
    fn snow_projection_matches_alignment_table() {
        if !real_assets_or_skip() {
            return;
        }
        // 雪天例（ADR-466 D8 用户原例骨架）：goal 序列 → Φ/T 段投影，
        // 对表文档 goal_phi_alignment_v1.md §1 的 phi 字段口径。
        let goals = ["setup_leader_trait", "setup_weather", "pivot", "sweep"];
        let segments =
            project_steps(&goals, GamescriptLibraryTable::embedded().vocab())
                .expect("雪天骨架 goal 全部在词表且有 phi");
        let expected = [
            (TemplateKind::T2, PhasePrimitive::Setup),   // Φ2(T2)
            (TemplateKind::T7, PhasePrimitive::Lock),    // Φ7(T7)
            (TemplateKind::T3, PhasePrimitive::Pivot),   // Φ3(T3)
            (TemplateKind::T1, PhasePrimitive::Harvest), // Φ8(T1)
        ];
        assert_eq!(segments.len(), expected.len());
        for (seg, (t, p)) in segments.iter().zip(expected.iter()) {
            assert_eq!((seg.source, seg.phase), (*t, *p), "投影段须逐位对齐对表");
        }
        // 近似透传：setup_leader_trait 是近似投影 ⇒ 骨架整体 approximation=true
        let (_, approximation) = project_steps_inner(&goals, GamescriptLibraryTable::embedded().vocab())
            .expect("同上");
        assert!(approximation, "近似投影必须透传（L1-019）");
    }

    #[test]
    fn consecutive_same_segments_are_kept_not_merged() {
        if !real_assets_or_skip() {
            return;
        }
        // 里程碑粒度口径：连续同 (template, phase) 段保留不合并（模块头登记）。
        let goals = ["sweep", "sweep", "break_wall"];
        let segments = project_steps(&goals, GamescriptLibraryTable::embedded().vocab())
            .expect("sweep/break_wall 均可投影");
        assert_eq!(segments.len(), 3, "连续同段必须保留");
        assert!(segments[0] == segments[1], "前两段同为 Φ8(T1) 且未合并");
        assert_eq!(segments[2].phase, PhasePrimitive::Pressure, "break_wall = Φ1(T1)");
    }

    #[test]
    fn projection_errors_are_explicit() {
        // 词表外 goal → Err 携带 id 与原因（禁猜）
        let err = project_steps(&["no_such_goal"], GamescriptLibraryTable::embedded().vocab())
            .unwrap_err();
        assert_eq!(err.goal, "no_such_goal");
        assert!(err.reason.contains("词表无此 goal"), "reason={}", err.reason);
        // phi 缺失（fixture 旧版词表）→ Err 显式缺口
        let old_vocab: GoalVocabFile = serde_json::from_value(json!({
            "vocab_version": "old",
            "goals": [{"id": "sweep", "name": "收割", "predicate": {}}]
        }))
        .expect("旧版词表可解析");
        let err = project_steps(&["sweep"], &old_vocab.goals).unwrap_err();
        assert!(err.reason.contains("缺 phi"), "reason={}", err.reason);
        // 码解析失败 → Err（fixture 带坏码）
        let bad_vocab: GoalVocabFile = serde_json::from_value(json!({
            "vocab_version": "bad",
            "goals": [{"id": "g", "name": "g", "predicate": {},
                "phi": {"primitive": "Φ11", "template": "T7", "dominant_bucket": "A1"}}]
        }))
        .expect("带 phi 的词表可解析");
        let err = project_steps(&["g"], &bad_vocab.goals).unwrap_err();
        assert!(err.reason.contains("primitive 码解析失败"), "reason={}", err.reason);
    }

    #[test]
    fn embedded_vocab_and_fingerprint_lookup() {
        if !real_assets_or_skip() {
            return;
        }
        let table = GamescriptLibraryTable::embedded();
        assert_eq!(table.vocab().len(), 12, "goal 词表 12 条（对表 v1 口径）");
        assert_eq!(table.vocab_version(), "2026-12-12.1");
        // 精确命中（升序多重集；乱序查询也命中）
        let hit = table.fingerprint_entry(&FP_MINED).expect("真实指纹应命中");
        assert_eq!(hit.provenance, "mined");
        assert!(hit.sample_insufficient, "该指纹样本不足（support=1）");
        let permuted = [FP_MINED[3], FP_MINED[1], FP_MINED[0], FP_MINED[2], FP_MINED[4], FP_MINED[5]];
        assert!(table.fingerprint_entry(&permuted).is_some(), "乱序查询=同一多重集");
        // 不匹配 → None
        let mut miss = FP_MINED;
        miss[5] += 1;
        assert!(table.fingerprint_entry(&miss).is_none());
        assert!(table.fingerprint_entry(&[]).is_none());
        // 真实条目单变体：goal_seq/freq/support 与生成物一致
        assert_eq!(hit.variants.len(), 1);
        assert!((hit.variants[0].freq - 100.0).abs() < 1e-9);
        assert_eq!(hit.variants[0].support, 1);
    }

    #[test]
    fn from_strs_fixture_parses_loose_schema() {
        // serde 宽松：缺 sample_insufficient/provenance 等字段 → 显式默认；未知字段忽略。
        let lib_json = r#"{
            "schema": "gamescript_library/v1",
            "vocab_version": "t",
            "unknown_top": 1,
            "entries": [{
                "fingerprint": [3, 5, 7],
                "variants": [{
                    "goal_seq": "sweep->sweep",
                    "freq": 100.0,
                    "support": 3,
                    "steps": [
                        {"goal": "sweep", "member": {"family_id": 9, "form_id": 91},
                         "actions": [{"type": "skill", "ref": 7010101}]},
                        {"goal": "sweep", "member": {"family_id": 9, "form_id": 91},
                         "actions": [{"type": "switch_in"}]},
                        {"goal": "sweep", "member": null, "actions": [{"type": "item", "ref": "进化之力"}]}
                    ]
                }]
            }]
        }"#;
        let vocab_json = r#"{
            "vocab_version": "t",
            "goals": [
                {"id": "sweep", "name": "收割", "predicate": {},
                 "phi": {"primitive": "Φ8", "template": "T1", "dominant_bucket": "A1"}}
            ]
        }"#;
        let table = GamescriptLibraryTable::from_strs(lib_json, vocab_json).expect("fixture 可解析");
        assert_eq!(table.vocab().len(), 1);
        // 库侧 fingerprint 升序存放（生成物不变量 [3,5,7]）；查询侧顺序任意（内部排序后比对）
        let hit = table.fingerprint_entry(&[7, 3, 5]).expect("多重集精确相等");
        assert_eq!(hit.support, 0, "缺 support ⇒ 显式默认 0");
        assert!(!hit.sample_insufficient, "缺 sample_insufficient ⇒ 默认 false");
        let v = &hit.variants[0];
        assert_eq!(v.steps.len(), 3);
        // ref 三形态：skill=u64 / switch_in=无 ref / item=String；member null 显式为 None
        assert_eq!(v.steps[0].actions[0].action_ref, Some(StepActionRef::Skill(7010101)));
        assert_eq!(v.steps[1].actions[0].action_ref, None, "switch_in 无 ref ⇒ None");
        assert_eq!(
            v.steps[2].actions[0].action_ref,
            Some(StepActionRef::Item("进化之力".into()))
        );
        assert_eq!(v.steps[2].member, None, "member null ⇒ None（显式缺口）");
    }

    fn authored_snow(fp: &[i64]) -> AuthoredSkeleton {
        serde_json::from_value(json!({
            "id": "authored_snow_1",
            "name": "雪天队·首领化铺场",
            "provenance": "authored",
            "vocab_version": "2026-12-12.1",
            "fingerprint": fp,
            "steps": [
                {"goal": "setup_leader_trait", "member": {"family_id": 4, "form_id": 10},
                 "actions": [{"type": "item", "ref": "进化之力"}], "note": "首领化压能耗"},
                {"goal": "setup_weather", "member": {"family_id": 4, "form_id": 10},
                 "actions": [{"type": "skill", "ref": 7050270}]},
                {"goal": "pivot", "member": {"family_id": 2, "form_id": 8},
                 "actions": [{"type": "switch_in", "ref": {"family_id": 2, "form_id": 8}}]},
                {"goal": "sweep", "member": {"family_id": 2, "form_id": 8}, "actions": []}
            ]
        }))
        .expect("authored fixture 可解析")
    }

    fn snow_slots() -> Vec<OpponentSlot> {
        vec![
            OpponentSlot { family_id: 4, form_id: 10, slot: 0 },
            OpponentSlot { family_id: 2, form_id: 8, slot: 2 },
        ]
    }

    #[test]
    fn authored_and_mined_coexist_without_dedup() {
        if !real_assets_or_skip() {
            return;
        }
        // D7 合流：同指纹 authored + mined 双源并存不去重
        let authored = vec![authored_snow(&FP_MINED)];
        let seeds = cold_start_seeds(&FP_MINED, &authored, &snow_slots(), 10);
        assert_eq!(seeds.len(), 2, "authored 1 + mined 变体 1 = 2（不去重）");
        assert_eq!(seeds[0].provenance, "authored", "score 降序：authored(1.0) 在前");
        assert!((seeds[0].score - 1.0).abs() < 1e-12);
        assert_eq!(seeds[0].label, "雪天队·首领化铺场");
        assert!(seeds[0].approximation, "setup_leader_trait 近似 ⇒ 透传 true");
        // mined 种子：support=1 ⇒ 1/3；freq=100 ⇒ ×1；sample_insufficient ⇒ ×0.5
        let expected = (1.0f64 / 3.0).min(1.0) * (100.0f64 / 100.0).clamp(0.3, 1.0) * 0.5;
        assert!((seeds[1].score - expected).abs() < 1e-12, "score={}", seeds[1].score);
        assert_eq!(seeds[1].provenance, "mined");
        assert!(seeds[1].score < seeds[0].score);
        // 骨架段 = 雪天投影（与对表一致）
        assert_eq!(seeds[0].segments.len(), 4);
        assert_eq!(seeds[0].segments[0], PhaseSegment { source: TemplateKind::T2, phase: PhasePrimitive::Setup });
    }

    #[test]
    fn slot_resolution_and_explicit_gaps() {
        if !real_assets_or_skip() {
            return;
        }
        // 首个 member 解析得到 lead_slot；新 member 按出现顺序进 switch_order；
        // member 查不到槽位 ⇒ lead=None / 不入 switch_order（显式）。
        let slots = snow_slots();
        let authored = vec![authored_snow(&FP_MINED)];
        let seeds = cold_start_seeds(&FP_MINED, &authored, &slots, 10);
        let a = &seeds[0];
        assert_eq!(a.lead_slot, Some(0), "首步 member(family 4) → slot 0");
        assert_eq!(a.switch_order, vec![2], "第三步新 member(family 2) → slot 2");

        // 首步 member 查不到 ⇒ lead_slot=None；后续新 member 照常进 switch_order
        let missing = vec![OpponentSlot { family_id: 2, form_id: 8, slot: 3 }];
        let seeds2 = cold_start_seeds(&FP_MINED, &authored, &missing, 10);
        assert_eq!(seeds2[0].lead_slot, None, "首步 member 查不到 ⇒ None（显式）");
        assert_eq!(seeds2[0].switch_order, vec![3]);

        // 完全无可见阵容：所有 member 查不到 ⇒ None + 空 switch_order
        let seeds3 = cold_start_seeds(&FP_MINED, &authored, &[], 10);
        assert_eq!(seeds3[0].lead_slot, None);
        assert!(seeds3[0].switch_order.is_empty());

        // mined 种子的槽位：代表实例 member 为 (4,10)（首步 energy_bank？核对手内 fixture）
        // ——不硬编码 mined 内部 member，只断言不 panic 且字段显式
        let mined = &seeds[1];
        let _ = (mined.lead_slot, mined.switch_order.as_slice());
    }

    #[test]
    fn fingerprint_mismatch_and_truncation() {
        if !real_assets_or_skip() {
            return;
        }
        let authored = vec![authored_snow(&FP_MINED)];
        // 指纹不匹配 ⇒ 无 authored 种子；库不命中 ⇒ 空集
        let mut other = FP_MINED;
        other[0] += 1;
        let seeds = cold_start_seeds(&other, &authored, &snow_slots(), 10);
        assert!(seeds.is_empty(), "指纹不匹配且库无此指纹 ⇒ 无种子");
        // 空指纹显式空集
        assert!(cold_start_seeds(&[], &authored, &snow_slots(), 10).is_empty());
        // max_seeds 截断：2 条种子按 score 降序留 1（authored 留存）
        let seeds = cold_start_seeds(&FP_MINED, &authored, &snow_slots(), 1);
        assert_eq!(seeds.len(), 1);
        assert_eq!(seeds[0].provenance, "authored");
        assert_eq!(cold_start_seeds(&FP_MINED, &authored, &snow_slots(), 0).len(), 0);
    }

    #[test]
    fn authored_projection_failure_is_skipped_explicitly() {
        if !real_assets_or_skip() {
            return;
        }
        // 投影失败（词表外 goal）的 authored 骨架不收录（显式缺口口径）；
        // 对账口径：3 条来源（坏 authored + 好 authored + mined 变体）→ 只出 2 条 seed
        let bad: AuthoredSkeleton = serde_json::from_value(json!({
            "id": "bad", "name": "坏骨架", "provenance": "authored",
            "vocab_version": "2026-12-12.1", "fingerprint": FP_MINED,
            "steps": [{"goal": "not_in_vocab", "member": {"family_id": 4, "form_id": 10}, "actions": []}]
        }))
        .expect("fixture 可解析");
        let authored = vec![bad, authored_snow(&FP_MINED)];
        let seeds = cold_start_seeds(&FP_MINED, &authored, &snow_slots(), 10);
        assert_eq!(seeds.len(), 2, "坏骨架不收录（否则 3）；可投影 authored + mined 变体照常");
        assert!(
            seeds.iter().all(|s| s.label != "坏骨架"),
            "投影失败的骨架不得出现在种子里"
        );
        assert_eq!(
            seeds.iter().filter(|s| s.provenance == "authored").count(),
            1,
            "可投影的 authored 恰好 1 条"
        );
    }

    #[test]
    fn ref_three_forms_deserialize_in_authored() {
        let sk = authored_snow(&FP_MINED);
        assert_eq!(sk.steps[0].actions[0].kind, "item");
        assert_eq!(
            sk.steps[0].actions[0].action_ref,
            Some(StepActionRef::Item("进化之力".into()))
        );
        assert_eq!(sk.steps[1].actions[0].action_ref, Some(StepActionRef::Skill(7050270)));
        assert_eq!(
            sk.steps[2].actions[0].action_ref,
            Some(StepActionRef::Member { family_id: 2, form_id: 8 })
        );
        assert_eq!(sk.note, None, "缺 note ⇒ None");
    }

    #[test]
    fn code_parsers_roundtrip_through_primitive_codes() {
        // from_code 与 primitive.rs 的 code() 互逆（码表真源不改——黄金快照锁死）
        for t in TemplateKind::ALL {
            let code = format!("T{}", t.index() + 1);
            assert_eq!(template_from_code(&code), Some(t), "code={code}");
        }
        for p in PhasePrimitive::ALL {
            let code = p.code();
            assert_eq!(phase_from_code(code), Some(p), "code={code}");
        }
        assert_eq!(template_from_code("T8"), None);
        assert_eq!(template_from_code("T0"), None);
        assert_eq!(template_from_code("Φ1"), None);
        assert_eq!(phase_from_code("T1"), None);
        assert_eq!(phase_from_code("Φ11"), None);
    }
}
