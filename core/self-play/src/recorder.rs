//! 回合级训练数据记录器（Dart `turn_recorder.dart` 移植，逐语义对齐）。
//!
//! - 每回合双视角各一份样本（数据增强，消除视角偏差）
//! - 标签延迟回填：`record_turn` 只挂起，`finish_game` 按对局结果回填并格式化 CSV 行
//! - 异常局（engine_error）由调用方 `discard_pending` 丢弃整局样本，不入表
//!   （Dart 语义：错误训练信号不进数据集，ADR-058 AD-3）

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::observation_filter::{FillPolicy, ObservationFilter, VisibilityRecord};
use battle_core::state_encoder::{EmbeddingProvider, StateEncoder};

/// 特征口径（ADR-140 §二 filter_policy 版本化）：omniscient = 全知（现状）；
/// observed = 观测滤镜口径（哨兵填充，仅离线自对弈模拟技能曝光）；
/// both = **单遍双特征**（teacher 专用：样本同时携带 `features`（全知）与
/// `features_observed`（观测）——同一次 rollout 出双份特征，双口径成本不翻倍；
/// CSV 列契约固定，自对弈 CSV 路径不支持 both，recorder 遇 Both 按全知处理）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FeatureMode {
    #[default]
    Omniscient,
    Observed,
    Both,
}

impl FeatureMode {
    /// manifest 字段值（`features_mode`）。
    pub fn as_str(self) -> &'static str {
        match self {
            FeatureMode::Omniscient => "omniscient",
            FeatureMode::Observed => "observed",
            FeatureMode::Both => "both",
        }
    }

    /// 观测口径对应的填充策略（全知口径为 none；both 的观测列 = sentinel）。
    pub fn filter_policy(self) -> &'static str {
        match self {
            FeatureMode::Omniscient => "none",
            FeatureMode::Observed | FeatureMode::Both => "sentinel",
        }
    }
}

/// 特征维度（编码器单一真相源）。
pub const FEATURE_DIM: usize = StateEncoder::K_TOTAL_DIMENSION;

/// CSV 元数据列数（v2：在 v1 的 7 列后追加 `final_skill` / `skill_choice`）。
///
/// 列序契约（Python 侧按列名取用，不依赖序号；本常量供行数断言与文档用）：
/// `game_index,turn,side_idx,winner_idx,end_reason,label,chosen_skill,final_skill,skill_choice,team_source,f0..f{N-1}`
///
/// **v3**（2026-11-10）：新增 `team_source`（`随机_真实` 这类逐局队伍来源）。
/// 起因：闸 2 抓到 12.5% 的退化局（2 回合结束 / 101 回合空转），但 manifest 只有
/// 分片聚合，**无法把退化局对上队伍来源** ⇒ 分不清「随机队太弱」还是「终局缺陷」。
/// 消费方按列名取数（`f<数字>` 定位特征列），多一列 meta 对旧读端无影响。
pub const CSV_META_COLUMNS: usize = 10;

/// CSV schema 版本（v2 = skill_choice + 实际执行动作入样本；manifest 同名字段标记）。
pub const CSV_SCHEMA_VERSION: &str = "v3";

struct PendingSample {
    game_index: usize,
    turn: i32,
    side_idx: usize,
    /// 决策时刻所选技能名（回合开始时快照；重选前的意图）。
    chosen_skill: Option<String>,
    /// **实际执行**的技能名（暂停重选后可能不同于 `chosen_skill`；标签噪声根治项）。
    final_skill: Option<String>,
    /// 实际执行动作的明暗分支（`light` / `dark`；非明暗技能为空）。
    skill_choice: Option<String>,
    features: Vec<f64>,
    /// 教师软标签(搜索蒸馏,ADR-059 V8;None = 终局胜负标签)。
    teacher: Option<f64>,
}

/// 逐局挂起缓冲 + 标签回填（流式语义：`finish_game` 返回本局 CSV 行，
/// 调用方立即落盘丢弃，内存恒定）。
pub struct TurnRecorder {
    pending: Vec<PendingSample>,
    /// 预训练 embedding 表（P2;None = 类型占位口径,即 v4a 特征）。
    provider: Option<std::sync::Arc<EmbeddingProvider>>,
    /// 中局局面采集窗口（ADR-087 nash-eval 保真度探针）：回合 ∈ [lo,hi] 且
    /// 对局未分胜负时克隆快照，每局至多 1 个（先到先得）；None = 不采集。
    pub capture_window: Option<(i32, i32)>,
    /// 采集到的中局局面（每局 ≤ 1；探针消费，常规批处理恒空）。
    pub captured_states: Vec<BattleState>,
    /// 与 `captured_states` **逐项对齐**的公开曝光快照（[side][槽][前4技能槽]）。
    /// ADR-140 观测口径 teacher 特征生成用：决策点的信息集 = 该时刻已曝光的技能。
    pub captured_reveals: Vec<[[[bool; 4]; 9]; 2]>,
    /// 决策点步进采集（teacher 标签管线 P1，ADR-117）：每 N 个回合**完成态**
    /// 克隆一次（= 下一决策点的决策时刻状态），`None`/0 = 不采集。
    /// **与 `capture_window` 互斥使用**（两者共用 `captured_states`，同时开启时
    /// capture_window 的「每局 ≤1」判空会被步进采集干扰）。
    pub capture_stride: Option<usize>,
    /// 本局队伍来源（`随机_真实`；v3 新增）。由 runner 在开局前设置。
    game_source: String,
    /// 特征口径（ADR-140）：Omniscient=全知（默认）/ Observed=观测滤镜（哨兵）。
    pub feature_mode: FeatureMode,
    /// 观测口径的公开曝光记录（[side][队伍原始槽 0..8][runtime 前 4 技能槽]）。
    /// 技能施放是公开事件，双方共享同一记录；替补/换下不重置（本局内永久）。
    revealed: [[[bool; 4]; 9]; 2],
    /// 基准模式（RM-AI-007）：跳过特征编码与训练样本挂起（对局结果仍完整），
    /// 避免 3008 维 encoder 成为 AI bench 的瓶颈。默认 false = 历史行为不变。
    skip_features: bool,
}

impl Default for TurnRecorder {
    fn default() -> Self {
        Self::new()
    }
}

impl TurnRecorder {
    pub fn new() -> Self {
        Self {
            pending: Vec::new(),
            game_source: String::new(),
            provider: None,
            capture_window: None,
            captured_states: Vec::new(),
            captured_reveals: Vec::new(),
            capture_stride: None,
            feature_mode: FeatureMode::Omniscient,
            revealed: [[[false; 4]; 9]; 2],
            skip_features: false,
        }
    }

    /// 基准模式记录器（RM-AI-007）：只保留对局元数据（来源/曝光），跳过
    /// 逐回合特征编码与训练样本缓冲——AI bench 不产出训练 CSV。
    pub fn benchmark() -> Self {
        let mut rec = Self::new();
        rec.skip_features = true;
        rec
    }

    /// 带预训练 embedding 表的记录器（P2,ADR-058 AD-4）。
    pub fn with_provider(provider: std::sync::Arc<EmbeddingProvider>) -> Self {
        Self {
            pending: Vec::new(),
            game_source: String::new(),
            provider: Some(provider),
            capture_window: None,
            captured_states: Vec::new(),
            captured_reveals: Vec::new(),
            capture_stride: None,
            feature_mode: FeatureMode::Omniscient,
            revealed: [[[false; 4]; 9]; 2],
            skip_features: false,
        }
    }

    /// 设置特征口径（ADR-140：omniscient → observed 双批产出）。
    pub fn with_mode(mut self, mode: FeatureMode) -> Self {
        self.feature_mode = mode;
        self
    }

    /// 标记公开曝光：某侧某槽精灵的 runtime 第 [skill_index] 技能已被看见。
    ///
    /// 只跟踪被编码的前 4 槽（per_skill 布局）；越界静默忽略。
    pub fn mark_revealed(&mut self, side: usize, slot: usize, skill_index: usize) {
        if side < 2 && slot < 9 && skill_index < 4 {
            self.revealed[side][slot][skill_index] = true;
        }
    }

    /// 当前公开曝光快照的拷贝（ADR-140：观测口径价值网叶评估 / 观测特征生成用）。
    pub fn revealed_snapshot(&self) -> [[[bool; 4]; 9]; 2] {
        self.revealed
    }

    /// 挂起中的样本数（异常局丢弃断言用）。
    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }

    /// 回合完成后调用：为双方各挂起一条样本（对齐 Dart `recordTurn`——
    /// 无论本回合是否分胜负都收集）。
    ///
    /// [turn] 与调用点的 `state.turn` 一致（1-based，引擎行动回合号）。
    /// [action0] / [action1] 为回合开始时双方所选动作（决策时刻快照）。
    /// [final0] / [final1] 为**本回合实际执行**的动作（暂停重选后可能与
    /// 决策时刻不同；CSV v2 起两列并存——训练标签取实际执行，元数据保决策意图）。
    pub fn record_turn(
        &mut self,
        state: &BattleState,
        game_index: usize,
        turn: i32,
        action0: Option<&BattleAction>,
        action1: Option<&BattleAction>,
        final0: Option<&BattleAction>,
        final1: Option<&BattleAction>,
        teacher: Option<[f64; 2]>,
    ) {
        // ADR-087 保真度探针：中局局面采集（每局 ≤1，窗口内先到先得）。
        if let Some((lo, hi)) = self.capture_window {
            if self.captured_states.is_empty()
                && state.winner.is_none()
                && turn >= lo
                && turn <= hi
            {
                self.captured_states.push(state.clone());
                self.captured_reveals.push(self.revealed);
            }
        }
        // ADR-117 teacher 标签：决策点步进采集（回合完成态 = 下一决策点）。
        if let Some(stride) = self.capture_stride {
            if stride > 0 && state.winner.is_none() && turn > 0 && (turn as usize) % stride == 0 {
                self.captured_states.push(state.clone());
                self.captured_reveals.push(self.revealed);
            }
        }
        // 基准模式（RM-AI-007）：不产出训练样本，跳过逐回合特征编码。
        if self.skip_features {
            return;
        }
        let skill0 = resolve_chosen_skill_name(state, 0, action0);
        let skill1 = resolve_chosen_skill_name(state, 1, action1);
        let final_skill0 = resolve_chosen_skill_name(state, 0, final0);
        let final_skill1 = resolve_chosen_skill_name(state, 1, final1);
        let choice0 = resolve_skill_choice(final0);
        let choice1 = resolve_skill_choice(final1);
        for side_idx in 0..2usize {
            let features = match self.feature_mode {
                // CSV 列契约固定、不承载双特征：Both 在自对弈 CSV 路径按全知处理
                // （双特征仅 teacher 批使用，ADR-140）。
                FeatureMode::Omniscient | FeatureMode::Both => match self.provider.as_deref() {
                    Some(p) => StateEncoder.encode_with(state, side_idx, p),
                    None => StateEncoder.encode(state, side_idx),
                },
                FeatureMode::Observed => {
                    // 观测口径（ADR-140）：敌方 = 1-side；可见性 = 本局公开曝光
                    // （技能施放公开）；配置/永久恒未观测（离线无推理链 → 哨兵 + M=0）。
                    let enemy = 1 - side_idx;
                    let records: Vec<VisibilityRecord> = (0..9)
                        .map(|slot| VisibilityRecord {
                            revealed_skills: self.revealed[enemy][slot],
                            ..Default::default()
                        })
                        .collect();
                    let (masked, bits) =
                        ObservationFilter::apply(state, side_idx, &records, FillPolicy::Sentinel);
                    StateEncoder.encode_with_reveal(
                        &masked,
                        side_idx,
                        self.provider.as_deref(),
                        &bits,
                    )
                }
            };
            self.pending.push(PendingSample {
                game_index,
                turn,
                side_idx,
                chosen_skill: if side_idx == 0 { skill0.clone() } else { skill1.clone() },
                final_skill: if side_idx == 0 {
                    final_skill0.clone()
                } else {
                    final_skill1.clone()
                },
                skill_choice: if side_idx == 0 { choice0.clone() } else { choice1.clone() },
                features,
                teacher: teacher.map(|t| t[side_idx]),
            });
        }
    }

    /// 局末回填标签并格式化该局 CSV 行（保持挂起插入顺序：逐回合 side0 → side1）。
    ///
    /// 标签语义（对齐 Dart `_computeLabel` / MCTS reward）：
    /// - 胜 1.0 / 负 0.0（按 `winner_idx` 与样本视角比较）
    /// - `max_turns`（超时）：`0.5 + (myHpRatio - oppHpRatio) * 0.4`，clamp [0,1]，
    ///   HP 比例 = 全队 currentHp / 全队 maxHp（含阵亡精灵）
    /// - `engine_error`：0.5（防御性分支；正常链路异常局整局丢弃不会走到这里）
    /// 设置本局队伍来源（`team0.source_team1.source`，如 `plaza_random`）。
    ///
    /// v3 新增：闸 2 要用它把退化局对上队伍来源，否则分不清「随机队太弱」与「终局缺陷」。
    pub fn set_game_source(&mut self, source: impl Into<String>) {
        self.game_source = source.into();
    }

    pub fn finish_game(
        &mut self,
        game_index: usize,
        winner_idx: usize,
        end_reason: &str,
        state: &BattleState,
    ) -> Vec<String> {
        let hp0 = state.sides.get(0).map(team_hp_ratio).unwrap_or(0.0);
        let hp1 = state.sides.get(1).map(team_hp_ratio).unwrap_or(0.0);
        let mut rows = Vec::new();
        let mut kept = Vec::new();
        for s in std::mem::take(&mut self.pending) {
            if s.game_index != game_index {
                kept.push(s);
                continue;
            }
            // 标签优先级:教师软标签(搜索蒸馏)>终局回填(ADR-059 V8)
            let label = match s.teacher {
                Some(v) => v.clamp(0.0, 1.0),
                None => compute_label(s.side_idx, winner_idx, end_reason, hp0, hp1),
            };
            rows.push(format_csv_row(&s, winner_idx, end_reason, label, &self.game_source));
        }
        self.pending = kept;
        rows
    }

    /// 异常局整局丢弃（engine_error 隔离）。
    pub fn discard_pending(&mut self) {
        self.pending.clear();
    }

    /// CSV 表头（ADR-058 AD-3 契约；**v2** 起在 `chosen_skill` 后追加
    /// `final_skill` / `skill_choice` 两列——Python 侧按列名取用，
    /// 特征列定位 `f<数字>` 不受影响，v1 消费方天然兼容）。
    pub fn csv_header() -> String {
        let mut h = String::from(
            "game_index,turn,side_idx,winner_idx,end_reason,label,chosen_skill,final_skill,skill_choice,team_source",
        );
        for i in 0..FEATURE_DIM {
            h.push_str(&format!(",f{}", i));
        }
        h
    }
}

/// 从决策动作解析稳定技能名（仅 UseSkill；SwitchPet / ResonanceOnly 留空）。
///
/// 技能名取自**记录时刻** `runtime_skills()`（含巧变变形后实际技能，
/// 对齐 Dart `_resolveChosenSkillName` 的取名时机）。
fn resolve_chosen_skill_name(
    state: &BattleState,
    side_idx: usize,
    action: Option<&BattleAction>,
) -> Option<String> {
    let action = action?;
    let idx = match action {
        BattleAction::UseSkill { skill_index, .. } => *skill_index as usize,
        _ => return None,
    };
    let side = &state.sides[side_idx];
    if side.pets.is_empty() {
        return None;
    }
    let pet = side.current_pet();
    pet.runtime_skills().get(idx).map(|s| s.name.clone())
}

fn team_hp_ratio(side: &BattleSide) -> f64 {
    let mut total = 0i64;
    let mut total_max = 0i64;
    for pet in &side.pets {
        total += pet.current_hp as i64;
        total_max += pet.max_hp as i64;
    }
    if total_max > 0 {
        total as f64 / total_max as f64
    } else {
        0.0
    }
}

fn compute_label(
    side_idx: usize,
    winner_idx: usize,
    end_reason: &str,
    hp0: f64,
    hp1: f64,
) -> f64 {
    if end_reason == "engine_error" {
        return 0.5;
    }
    let is_win = winner_idx == side_idx;
    if end_reason == "max_turns" {
        let my = if side_idx == 0 { hp0 } else { hp1 };
        let opp = if side_idx == 0 { hp1 } else { hp0 };
        return (0.5 + (my - opp) * 0.4).clamp(0.0, 1.0);
    }
    if is_win {
        1.0
    } else {
        0.0
    }
}

fn format_csv_row(
    s: &PendingSample,
    winner_idx: usize,
    end_reason: &str,
    label: f64,
    team_source: &str,
) -> String {
    let mut row = format!(
        "{},{},{},{},{},{:.6},{},{},{},{}",
        s.game_index,
        s.turn,
        s.side_idx,
        winner_idx,
        end_reason,
        label,
        csv_field(s.chosen_skill.as_deref().unwrap_or("")),
        csv_field(s.final_skill.as_deref().unwrap_or("")),
        csv_field(s.skill_choice.as_deref().unwrap_or("")),
        csv_field(team_source)
    );
    for v in &s.features {
        row.push(',');
        row.push_str(&format!("{}", v));
    }
    row
}

/// 从动作解析明暗分支（`light` / `dark`；非 UseSkill 或未指定 → None）。
fn resolve_skill_choice(action: Option<&BattleAction>) -> Option<String> {
    match action? {
        BattleAction::UseSkill { skill_choice, .. } => skill_choice.map(|c| match c {
            battle_core::models::skill_choice::SkillChoice::Light => "light".to_string(),
            battle_core::models::skill_choice::SkillChoice::Dark => "dark".to_string(),
        }),
        _ => None,
    }
}

/// CSV 字段转义（含逗号/引号/换行才加引号，Dart `_csvField` 同语义）。
fn csv_field(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn label_backfill_win_lose_and_timeout_formula() {
        // 胜/负
        assert_eq!(compute_label(0, 0, "all_pets_fainted", 0.9, 0.1), 1.0);
        assert_eq!(compute_label(1, 0, "all_pets_fainted", 0.9, 0.1), 0.0);
        assert_eq!(compute_label(1, 1, "lives_depleted", 0.2, 0.8), 1.0);
        // 超时：0.5 + (my - opp) * 0.4
        let l0 = compute_label(0, 0, "max_turns", 0.7, 0.3);
        assert!((l0 - 0.66).abs() < 1e-9);
        let l1 = compute_label(1, 0, "max_turns", 0.7, 0.3);
        assert!((l1 - 0.34).abs() < 1e-9);
        // clamp 边界（浮点用近似比较）
        let hi = compute_label(0, 0, "max_turns", 1.0, 0.0);
        assert!((hi - 0.9).abs() < 1e-9);
        let lo = compute_label(0, 0, "max_turns", 0.0, 1.0);
        assert!((lo - 0.1).abs() < 1e-9);
        // 异常中性
        assert_eq!(compute_label(0, 0, "engine_error", 1.0, 0.0), 0.5);
    }

    #[test]
    fn csv_field_quotes_only_when_needed() {
        assert_eq!(csv_field("飞叶快刀"), "飞叶快刀");
        assert_eq!(csv_field(""), "");
        assert_eq!(csv_field("a,b"), "\"a,b\"");
        assert_eq!(csv_field("a\"b"), "\"a\"\"b\"");
    }

    #[test]
    fn header_has_meta_plus_v8_features() {
        let h = TurnRecorder::csv_header();
        // CSV v3：10 元数据列（v2 的 9 列 + team_source）
        assert!(h.starts_with(
            "game_index,turn,side_idx,winner_idx,end_reason,label,chosen_skill,final_skill,skill_choice,team_source,f0"
        ));
        // v8（ADR-139 v1.5）：FEATURE_DIM 跟随 StateEncoder::K_TOTAL_DIMENSION = 3008
        assert!(h.ends_with(",f3007"));
        assert_eq!(FEATURE_DIM, 3008);
        assert_eq!(CSV_META_COLUMNS, 10);
        assert_eq!(h.split(',').count(), CSV_META_COLUMNS + FEATURE_DIM);
    }

    #[test]
    fn discard_pending_drops_all() {
        let mut rec = TurnRecorder::new();
        assert_eq!(rec.pending_len(), 0);
        // 空状态 record 两条（编码器对空 BattleState 可编码，引擎测试同款）
        let state = BattleState::default();
        rec.record_turn(&state, 3, 1, None, None, None, None, None);
        assert_eq!(rec.pending_len(), 2);
        rec.discard_pending();
        assert_eq!(rec.pending_len(), 0);
    }

    #[test]
    fn finish_game_returns_ordered_rows_and_keeps_other_games() {
        let mut rec = TurnRecorder::new();
        let state = BattleState::default();
        rec.record_turn(&state, 1, 1, None, None, None, None, None);
        rec.record_turn(&state, 2, 1, None, None, None, None, None);
        // 只回填 game 1；game 2 的挂起保留
        let rows = rec.finish_game(1, 0, "all_pets_fainted", &state);
        assert_eq!(rows.len(), 2);
        assert!(rows[0].starts_with("1,1,0,0,all_pets_fainted,"));
        assert!(rows[1].starts_with("1,1,1,0,all_pets_fainted,"));
        // 双视角配对：同回合 side0/side1 各一条、特征列数一致
        assert_eq!(rows[0].split(',').count(), rows[1].split(',').count());
        assert_eq!(rows[0].split(',').count(), CSV_META_COLUMNS + FEATURE_DIM);
        assert_eq!(rec.pending_len(), 2);
    }

    /// 观测口径（ADR-140 P1.2）：observed 特征 ≠ 全知；曝光位进入 M 段，
    /// 未曝光敌方技能被哨兵降级。
    #[test]
    fn observed_mode_differs_and_marks_revealed() {
        use battle_core::models::battle_pet_spec::BattlePetSpec;
        use battle_core::models::battle_skill_spec::BattleSkillSpec;
        use battle_core::models::pet_battle_state::PetBattleState;
        let mk_pet = |id: &str| PetBattleState {
            spec: BattlePetSpec {
                id: id.into(),
                name: id.into(),
                types: vec!["fire".into()],
                skills: vec![
                    BattleSkillSpec {
                        name: "冲撞".into(),
                        power: 100,
                        category: "physical".into(),
                        r#type: "normal".into(),
                        ..Default::default()
                    },
                    BattleSkillSpec {
                        name: "猛击".into(),
                        power: 80,
                        category: "physical".into(),
                        r#type: "normal".into(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 500,
            current_hp: 500,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        };
        let mut state = BattleState::default();
        state.sides = vec![
            BattleSide {
                pets: vec![mk_pet("a")],
                current_idx: 0,
                ..Default::default()
            },
            BattleSide {
                pets: vec![mk_pet("b")],
                current_idx: 0,
                ..Default::default()
            },
        ];
        // 全知口径
        let mut rec_know = TurnRecorder::new();
        rec_know.record_turn(&state, 0, 1, None, None, None, None, None);
        // 观测口径：敌方（side 1）槽 0 的技能槽 0 已曝光
        let mut rec_obs = TurnRecorder::new().with_mode(FeatureMode::Observed);
        rec_obs.mark_revealed(1, 0, 0);
        rec_obs.record_turn(&state, 0, 1, None, None, None, None, None);
        assert_eq!(rec_know.pending_len(), 2);
        assert_eq!(rec_obs.pending_len(), 2);
        let fk = &rec_know.pending[0].features;
        let fo = &rec_obs.pending[0].features;
        assert_ne!(fk, fo, "观测口径必须与全知不同");
        // M 段：全知全 1；观测侧（side0 视角，敌方=side1）技能槽 0 位=1、其余=0
        let (m_off, m_end) = StateEncoder::m_range();
        assert_eq!(m_end - m_off, 80);
        assert!(fk[m_off..m_end].iter().all(|&v| v == 1.0), "全知 M 全 1");
        let m = &fo[m_off..m_end];
        assert_eq!(m[0..8], [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]);
        // 未曝光敌方技能被降级：敌方槽位技能的 per_skill 占位与真值不同 → 已由
        // 整体特征不等覆盖；此处断言曝光槽（敌方技能 0）仍非零 embedding 来源。
        assert!(fo.iter().any(|&v| v != 0.0));
    }

    /// teacher 采集的曝光快照与状态快照逐项对齐（ADR-140 P1.3）。
    #[test]
    fn capture_snapshots_reveals_aligned() {
        let mut rec = TurnRecorder::new();
        rec.capture_stride = Some(1);
        rec.mark_revealed(1, 0, 2);
        rec.record_turn(&BattleState::default(), 0, 1, None, None, None, None, None);
        assert_eq!(rec.captured_states.len(), 1);
        assert_eq!(rec.captured_reveals.len(), 1);
        assert!(rec.captured_reveals[0][1][0][2], "曝光快照应随采集对齐");
        assert!(!rec.captured_reveals[0][0][0][2], "未曝光侧不应置位");
    }
}
