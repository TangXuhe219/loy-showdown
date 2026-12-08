/// 敌方博弈建模（EnemyModel）· Rust 版（本局实时）。
///
/// 行为契约基准：Flutter 参考端 `lib/application/battle_record/battle_advisor.dart`
/// 中 `MctsBattleAdvisor` 的敌方建模部分（recordEnemyAction + _updatePosterior +
/// _computeLikelihood + _analyzeTendency）。参考端为唯一验收基准（codereview 10.6），
/// 此处复刻其行为与信息密度，不另造分类。
///
/// 实际实现效果：
/// - 每回合敌方**指令动作**生效后调用 [EnemyModel::observe] 观测一次
///   （引擎强制动作如阵亡/强制换人不属于敌方指令，由调用方负责排除）；
/// - 观测按动作类型归类（UseSkill→Attack / SwitchPet→Switch / ResonanceOnly→Other，
///   与 Flutter isAttack/isSwitch 纯类型判定一致），更新 5 战术风格贝叶斯后验；
/// - 后验先验均匀 0.2，每观测 = 旧后验 × 似然 → 归一化；似然表与 Flutter
///   `_computeLikelihood` 完全同表；
/// - [EnemyModel::tendency] 输出主/次风格 + 概率 + 置信度（观测数 <4 低 / 4~6 中 / >=7 高）
///   + 应对建议文案（与 Flutter `_buildTendencySuggestion` 同文案）。
///
/// 纯逻辑层（L2-004）：不依赖 UI / IO / WASM / 全局状态，可脱离平台单测；
/// 敌方动作历史有界（丢弃最旧），后验随观测持续收敛。
///
/// 注：风格倾向的「概率」是贝叶斯后验（模型认为敌方属该风格的程度），
/// 不是「敌方下一回合会打哪种牌」——后者由敌侧 MCTS 分布预测提供（wasm 层
/// battle_session::enemy_prediction_summary，对齐 Flutter _predictEnemyActions）。

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

/// 战术风格（对齐 Flutter `TacticalStyle` 枚举序与语义）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TacticalStyle {
    /// 强攻型：偏好高伤害技能，少换人，少防御。
    Aggressive,
    /// 消耗型：偏好状态/debuff 技能，频繁换人联防。
    Stall,
    /// 干扰型：偏好控制/异常状态，打乱节奏。
    Disruptive,
    /// 强化推队型：早期强化 buff，中期爆发推队。
    Sweeper,
    /// 联防轮转型：频繁换人寻找优势对位。
    Pivot,
}

impl TacticalStyle {
    pub const ALL: [TacticalStyle; 5] = [
        TacticalStyle::Aggressive,
        TacticalStyle::Stall,
        TacticalStyle::Disruptive,
        TacticalStyle::Sweeper,
        TacticalStyle::Pivot,
    ];

    /// 序列化名（与 Flutter `TacticalStyle.name` 一致，供 wasm/UI 消费）。
    pub fn name(&self) -> &'static str {
        match self {
            TacticalStyle::Aggressive => "aggressive",
            TacticalStyle::Stall => "stall",
            TacticalStyle::Disruptive => "disruptive",
            TacticalStyle::Sweeper => "sweeper",
            TacticalStyle::Pivot => "pivot",
        }
    }

    /// 中文标签（与 Flutter `TacticalStyle.label` 一致）。
    pub fn label(&self) -> &'static str {
        match self {
            TacticalStyle::Aggressive => "强攻型",
            TacticalStyle::Stall => "消耗型",
            TacticalStyle::Disruptive => "干扰型",
            TacticalStyle::Sweeper => "强化推队型",
            TacticalStyle::Pivot => "联防轮转型",
        }
    }

    /// 风格描述（与 Flutter `TacticalStyle.description` 一致）。
    pub fn description(&self) -> &'static str {
        match self {
            TacticalStyle::Aggressive => "偏好高伤害技能，少换人，少防御",
            TacticalStyle::Stall => "偏好状态/debuff 技能，频繁换人联防",
            TacticalStyle::Disruptive => "偏好控制/异常状态，打乱节奏",
            TacticalStyle::Sweeper => "早期强化 buff，中期爆发推队",
            TacticalStyle::Pivot => "频繁换人寻找优势对位",
        }
    }

    /// 应对建议（与 Flutter `_buildTendencySuggestion` 同文案）。
    pub fn suggestion(&self) -> &'static str {
        match self {
            TacticalStyle::Aggressive => "敌方偏好强攻，建议换上高耐久精灵联防，消耗其能量",
            TacticalStyle::Stall => "敌方偏好消耗，建议速战速决，避免拖入持久战",
            TacticalStyle::Disruptive => "敌方偏好干扰，注意保持能量储备，防止被控制",
            TacticalStyle::Sweeper => "敌方可能强化推队，注意打断其 buff 叠加",
            TacticalStyle::Pivot => "敌方频繁换人，预判其切换目标，提前准备克制",
        }
    }

    pub fn index(&self) -> usize {
        *self as usize
    }
}

/// 敌方动作归类（对齐 Flutter `_updatePosterior` 的 isAttack/isSwitch/other 三档判定）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum EnemyActionKind {
    /// 使用技能（UseSkill，纯类型判定；聚能/防御等技能在 Flutter 中也归此档）。
    Attack,
    /// 换人（SwitchPet）。
    Switch,
    /// 其他（ResonanceOnly）。
    Other,
}

impl EnemyActionKind {
    pub fn name(&self) -> &'static str {
        match self {
            EnemyActionKind::Attack => "attack",
            EnemyActionKind::Switch => "switch",
            EnemyActionKind::Other => "other",
        }
    }
}

/// 单次敌方动作观测（倾向识别输入 + 近期动作展示）。
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct EnemyActionObservation {
    pub kind: EnemyActionKind,
    /// 人类可读动作名（如技能名「光之冲击」/「换人→迪莫」/「仅共鸣」），由调用方从状态生成。
    pub label: String,
}

/// 倾向置信度（对齐 Flutter `TendencyConfidence`：按观测回合数分档）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TendencyConfidence {
    /// 前 3 回合，数据不足。
    Low,
    /// 4-6 回合，初步判断。
    Medium,
    /// 7+ 回合，较为可靠。
    High,
}

impl TendencyConfidence {
    pub fn name(&self) -> &'static str {
        match self {
            TendencyConfidence::Low => "low",
            TendencyConfidence::Medium => "medium",
            TendencyConfidence::High => "high",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            TendencyConfidence::Low => "低",
            TendencyConfidence::Medium => "中",
            TendencyConfidence::High => "高",
        }
    }

    pub fn description(&self) -> &'static str {
        match self {
            TendencyConfidence::Low => "前 3 回合，数据不足",
            TendencyConfidence::Medium => "4-6 回合，初步判断",
            TendencyConfidence::High => "7+ 回合，较为可靠",
        }
    }
}

/// 倾向分析输出（对应 Flutter `TendencyAnalysis`）。
#[derive(Debug, Clone)]
pub struct TendencySummary {
    pub primary: TacticalStyle,
    pub primary_probability: f64,
    pub secondary: TacticalStyle,
    pub secondary_probability: f64,
    pub confidence: TendencyConfidence,
    pub suggestion: String,
}

/// 敌方博弈模型（一局内的实时倾向识别）。
///
/// 局内习惯**聚合快照**（ADR-135 P1-c：随对局按 role id 落库的"博弈习惯画像"原料）。
///
/// 只含聚合计数（**无逐回合轨迹**——隐私面纪律见 ADR-135 §7）；由 [EnemyModel::habit_snapshot] 产出。
#[derive(Debug, Clone, PartialEq)]
pub struct HabitSnapshot {
    /// 观测回合数（敌方指令动作生效次数）。
    pub observed_turns: usize,
    /// 三档计数 `[攻击, 换人, 其他]`。
    pub kind_counts: [u32; 3],
    /// 残血（HP<30%）分档计数（观测分桶，非决策规则）。
    pub low_hp_kind_counts: [u32; 3],
    /// 身份键去重总数（截断前的 distinct 数——截断不失真）。
    pub identities_distinct: usize,
    /// Top 身份计数（次数降序 + 同次数字典序；已按请求截断）。
    pub top_identities: Vec<(String, u32)>,
}

/// 习惯快照 schema 版本（消费端按此判形态；随契约变更递增）。
pub const HABIT_SNAPSHOT_SCHEMA: &str = "habit_v1";

/// 生命周期：`battle_session::start` 时 new（先验均匀 0.2），每回合敌方动作结算后
/// observe，对局结束随会话丢弃（[EnemyModel::reset] 支持显式重置）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct EnemyModel {
    /// 本局敌方动作观测（有界，丢弃最旧；倾向识别依赖 kind 与计数，历史仅供近期展示）。
    pub history: Vec<EnemyActionObservation>,
    /// 5 战术风格贝叶斯后验（与 [TacticalStyle::ALL] 同序，和为 1）。
    posterior: [f64; 5],
    /// 局内习惯在线统计（ADR-122 P2，2026-10-15 · CORR-BATTLE-018③）：
    /// 动作身份 → 出现次数。身份键 = [Self::action_identity]（skill:{名}/switch/other），
    /// 随对局在线更新、随会话丢弃——**只准局内动态观测，不做习惯库先验**。
    identity_counts: std::collections::HashMap<String, u32>,
    /// 动作档终生计数（Attack/Switch/Other；history 有界故单列）。
    kind_counts: [u32; 3],
    /// 残血（HP<30%）时的动作档计数（残血行为倾向统计）。
    low_hp_kind_counts: [u32; 3],
}

impl Default for EnemyModel {
    fn default() -> Self {
        Self::new()
    }
}

impl EnemyModel {
    pub fn new() -> Self {
        Self {
            history: Vec::new(),
            posterior: [0.2; 5],
            identity_counts: std::collections::HashMap::new(),
            kind_counts: [0; 3],
            low_hp_kind_counts: [0; 3],
        }
    }

    /// 观测次数（即敌方指令动作回合数；倾向置信度分档依据）。
    pub fn observed_turns(&self) -> usize {
        self.history.len()
    }

    pub fn posterior(&self) -> &[f64; 5] {
        &self.posterior
    }

    /// 记录一次敌方动作并更新后验。
    ///
    /// [label]：调用方生成的展示名（技能名/换人目标/仅共鸣）。
    pub fn observe(&mut self, action: BattleAction, label: String) {
        let kind = Self::kind_of(&action);
        self.observe_kind(kind, label);
    }

    /// 记录一次已归类的敌方动作并更新后验。
    pub fn observe_kind(&mut self, kind: EnemyActionKind, label: String) {
        self.history.push(EnemyActionObservation {
            kind,
            label,
        });
        // 有界历史（丢弃最旧；倾向识别不依赖长度上限，仅为控制内存与展示）
        if self.history.len() > 32 {
            self.history.remove(0);
        }

        let kind_idx = match kind {
            EnemyActionKind::Attack => 0usize,
            EnemyActionKind::Switch => 1,
            EnemyActionKind::Other => 2,
        };
        self.kind_counts[kind_idx] += 1;
        for (i, style) in TacticalStyle::ALL.iter().enumerate() {
            self.posterior[i] *= LIKELIHOOD[style.index()][kind_idx];
        }
        let total: f64 = self.posterior.iter().sum();
        if total > 0.0 {
            for p in self.posterior.iter_mut() {
                *p /= total;
            }
        }
    }

    /// 动作类型归类（纯类型判定，对齐 Flutter isAttack/isSwitch）。
    pub fn kind_of(action: &BattleAction) -> EnemyActionKind {
        match action {
            BattleAction::UseSkill { .. } => EnemyActionKind::Attack,
            BattleAction::SwitchPet { .. } => EnemyActionKind::Switch,
            BattleAction::ResonanceOnly => EnemyActionKind::Other,
            // 等待：非攻击非换人，归 Other（不引入新类型）。
            BattleAction::Wait => EnemyActionKind::Other,
        }
    }

    /// 动作身份键（习惯统计与 [crate::opponent_sampler::HabitOpponentSampler] 共用
    /// 单点，L2-011）：UseSkill → `skill:{技能名}`（解析不到回退 `skill:?`）；
    /// SwitchPet → `switch`（换人目标不入键——目标是应变而非习惯）；ResonanceOnly → `other`。
    pub fn action_identity(state: &BattleState, side_idx: usize, action: &BattleAction) -> String {
        match action {
            BattleAction::UseSkill { skill_index, .. } => {
                let name = state.sides[side_idx]
                    .current_pet()
                    .runtime_skills()
                    .get(*skill_index)
                    .map(|s| s.name.clone())
                    .unwrap_or_default();
                if name.is_empty() {
                    "skill:?".to_string()
                } else {
                    format!("skill:{name}")
                }
            }
            BattleAction::SwitchPet { .. } => "switch".to_string(),
            BattleAction::ResonanceOnly => "other".to_string(),
            // 等待：无技能无目标，与 ResonanceOnly 同用 `other`（「非攻击非换人」桶）。
            BattleAction::Wait => "other".to_string(),
        }
    }

    /// 记录一次敌方动作（倾向后验/历史 + 局内习惯统计一次喂入，ADR-122 P2）。
    ///
    /// [side_idx] = 敌方侧索引（会话内恒 1）；残血分桶线 = HP<30%——与旧三规则残血线
    /// 同值，但**仅作统计分桶**（观测语义），不构成任何决策规则（口径⑤禁 if-else）。
    pub fn observe_with_habit(
        &mut self,
        action: BattleAction,
        label: String,
        state: &BattleState,
        side_idx: usize,
    ) {
        let identity = Self::action_identity(state, side_idx, &action);
        let hp_ratio = {
            let p = state.sides[side_idx].current_pet();
            if p.max_hp > 0 {
                p.current_hp as f64 / p.max_hp as f64
            } else {
                1.0
            }
        };
        let kind = Self::kind_of(&action);
        self.observe_kind(kind, label);
        *self.identity_counts.entry(identity).or_insert(0) += 1;
        if hp_ratio < 0.3 {
            let kind_idx = match kind {
                EnemyActionKind::Attack => 0usize,
                EnemyActionKind::Switch => 1,
                EnemyActionKind::Other => 2,
            };
            self.low_hp_kind_counts[kind_idx] += 1;
        }
    }

    /// 动作档习惯分布（局内在线统计）：平滑 (计数 + α/3) / (总数 + α)，α=2 均匀
    /// 伪计数——纯统计平滑防 1~2 次观测过拟合，不是先验知识（口径③）。
    /// 观测 <3 回合 → None（数据不足不出数）。
    pub fn habit_kind_distribution(&self) -> Option<[f64; 3]> {
        if self.observed_turns() < 3 {
            return None;
        }
        const ALPHA: f64 = 2.0;
        let total: f64 = self.kind_counts.iter().map(|&c| c as f64).sum();
        if total <= 0.0 {
            return None;
        }
        Some(std::array::from_fn(|i| {
            (self.kind_counts[i] as f64 + ALPHA / 3.0) / (total + ALPHA)
        }))
    }

    /// 局内习惯**聚合快照**（ADR-135 P1-c）：随对局按 role id 落库的"博弈习惯画像"原料。
    ///
    /// 只含**聚合计数**（不含逐回合轨迹——隐私面纪律见 ADR-135 §7）；身份计数按次数降序
    /// 截 `top_identities` 条（默认 8，防载荷膨胀；截断数如实记在 `identities_total`）。
    pub fn habit_snapshot(&self, top_identities: usize) -> HabitSnapshot {
        let mut identities: Vec<(String, u32)> = self
            .identity_counts
            .iter()
            .map(|(k, v)| (k.clone(), *v))
            .collect();
        // 次数降序；同次数按身份字典序（确定性输出，便于跨局比对）
        identities.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let identities_total = identities.len();
        identities.truncate(top_identities);
        HabitSnapshot {
            observed_turns: self.observed_turns(),
            kind_counts: self.kind_counts,
            low_hp_kind_counts: self.low_hp_kind_counts,
            identities_distinct: identities_total,
            top_identities: identities,
        }
    }

    /// 残血时动作档分布（同平滑；残血观测 <2 次 → None）。
    pub fn habit_low_hp_kind_distribution(&self) -> Option<[f64; 3]> {
        let total: f64 = self.low_hp_kind_counts.iter().map(|&c| c as f64).sum();
        if total < 2.0 {
            return None;
        }
        const ALPHA: f64 = 2.0;
        Some(std::array::from_fn(|i| {
            (self.low_hp_kind_counts[i] as f64 + ALPHA / 3.0) / (total + ALPHA)
        }))
    }

    /// 动作身份计数（习惯条件采样器的权重来源；局内在线，随会话丢弃）。
    pub fn habit_identity_counts(&self) -> &std::collections::HashMap<String, u32> {
        &self.identity_counts
    }

    /// 倾向分析（主/次风格 + 概率 + 置信 + 建议）。
    pub fn tendency(&self) -> TendencySummary {
        let mut order: Vec<usize> = (0..5).collect();
        order.sort_by(|&a, &b| {
            self.posterior[b]
                .partial_cmp(&self.posterior[a])
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let primary = TacticalStyle::ALL[order[0]];
        let secondary = if order.len() > 1 {
            TacticalStyle::ALL[order[1]]
        } else {
            primary
        };
        let turns = self.observed_turns();
        let confidence = if turns >= 7 {
            TendencyConfidence::High
        } else if turns >= 4 {
            TendencyConfidence::Medium
        } else {
            TendencyConfidence::Low
        };
        TendencySummary {
            primary,
            primary_probability: self.posterior[order[0]],
            secondary,
            secondary_probability: self.posterior[order[1]],
            confidence,
            suggestion: primary.suggestion().to_string(),
        }
    }

    /// 重置（新对局时调用）：清空历史与习惯计数、后验恢复均匀先验 0.2。
    pub fn reset(&mut self) {
        self.history.clear();
        self.posterior = [0.2; 5];
        self.identity_counts.clear();
        self.kind_counts = [0; 3];
        self.low_hp_kind_counts = [0; 3];
    }
}

/// 似然表（对齐 Flutter `_computeLikelihood`）：
/// 行 = 风格（Aggressive/Stall/Disruptive/Sweeper/Pivot），
/// 列 = 动作档（Attack=0 / Switch=1 / Other=2）。
const LIKELIHOOD: [[f64; 3]; 5] = [
    [1.5, 0.3, 0.8], // aggressive：强攻偏好攻击，极少换人
    [0.8, 1.5, 1.0], // stall：消耗偏好换人联防
    [1.2, 0.8, 1.0], // disruptive：攻击偏多（控制技也算攻击档）
    [1.0, 0.5, 1.5], // sweeper：蓄力/其他非攻击动作（强化）偏好
    [0.6, 2.0, 0.8], // pivot：换人频率显著
];

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::{BattlePetSpec, BattleSide, BattleState, BattleTeamSpec, PetBattleState};

    /// 敌方单宠状态（side 1，技能=撞击），供 action_identity/习惯统计用。
    fn state_with_skills() -> BattleState {
        let spec = BattlePetSpec {
            id: "e0".into(),
            name: "敌".into(),
            types: vec!["normal".into()],
            level: 50,
            skills: vec![battle_core::BattleSkillSpec {
                name: "撞击".into(),
                power: 40,
                r#type: "normal".into(),
                category: "physical".into(),
                energy_cost: 5,
                ..Default::default()
            }],
            ..Default::default()
        };
        let pet = PetBattleState::new(spec.clone(), 1, 500, 10, 10);
        let side = BattleSide::new(
            BattleTeamSpec {
                player_id: "e".into(),
                player_name: "e".into(),
                pets: vec![spec],
                ..Default::default()
            },
            vec![pet],
        );
        let dummy_spec = BattlePetSpec {
            id: "d0".into(),
            name: "靶".into(),
            ..Default::default()
        };
        let dummy = PetBattleState::new(dummy_spec.clone(), 2, 500, 10, 10);
        let dummy_side = BattleSide::new(
            BattleTeamSpec {
                player_id: "d".into(),
                player_name: "d".into(),
                pets: vec![dummy_spec],
                ..Default::default()
            },
            vec![dummy],
        );
        BattleState::new(vec![dummy_side, side])
    }

    /// 身份键单点（习惯统计与采样器共用）：技能名 / 换人 / 其他。
    #[test]
    fn action_identity_keys() {
        let state = state_with_skills();
        assert_eq!(EnemyModel::action_identity(&state, 1, &use_skill()), "skill:撞击");
        assert_eq!(EnemyModel::action_identity(&state, 1, &switch_pet()), "switch");
        assert_eq!(
            EnemyModel::action_identity(&state, 1, &BattleAction::ResonanceOnly),
            "other"
        );
    }

    /// ADR-122 P2：局内习惯在线统计——身份计数/档计数/残血分桶/平滑分布/reset。
    #[test]
    fn habit_online_statistics() {
        let mut state = state_with_skills();
        let mut m = EnemyModel::new();

        // 满血两回攻击
        m.observe_with_habit(use_skill(), "撞击".to_string(), &state, 1);
        m.observe_with_habit(use_skill(), "撞击".to_string(), &state, 1);
        // 残血（HP 20% < 30%）两回换人
        state.sides[1].current_pet_mut().current_hp = 100;
        m.observe_with_habit(switch_pet(), String::new(), &state, 1);
        m.observe_with_habit(switch_pet(), String::new(), &state, 1);

        assert_eq!(m.habit_identity_counts().get("skill:撞击"), Some(&2));
        assert_eq!(m.habit_identity_counts().get("switch"), Some(&2));
        let dist = m.habit_kind_distribution().expect("4 回合观测应出分布");
        assert!((dist[0] - 0.5).abs() < 0.2, "攻击占比应约半，实际 {dist:?}");
        let low = m.habit_low_hp_kind_distribution().expect("残血观测 2 次应出分布");
        assert!(low[1] > low[0], "残血时换人偏好应显著，实际 {low:?}");

        m.reset();
        assert!(m.habit_identity_counts().is_empty(), "reset 应清空习惯计数");
        assert!(m.habit_kind_distribution().is_none(), "reset 后观测不足不出数");
    }

    fn use_skill() -> BattleAction {
        BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        }
    }

    fn switch_pet() -> BattleAction {
        BattleAction::SwitchPet {
            pet_index: 1,
            use_resonance: false,
        }
    }

    #[test]
    fn initial_posterior_uniform() {
        let m = EnemyModel::new();
        assert_eq!(m.observed_turns(), 0);
        for p in m.posterior() {
            assert!((p - 0.2).abs() < 1e-9);
        }
    }

    #[test]
    fn kind_of_classification() {
        assert_eq!(EnemyModel::kind_of(&use_skill()), EnemyActionKind::Attack);
        assert_eq!(EnemyModel::kind_of(&switch_pet()), EnemyActionKind::Switch);
        assert_eq!(
            EnemyModel::kind_of(&BattleAction::ResonanceOnly),
            EnemyActionKind::Other
        );
    }

    #[test]
    fn posterior_sums_to_one_after_observations() {
        let mut m = EnemyModel::new();
        for i in 0..10 {
            let action = match i % 3 {
                0 => use_skill(),
                1 => switch_pet(),
                _ => BattleAction::ResonanceOnly,
            };
            m.observe(action, format!("obs{i}"));
        }
        let total: f64 = m.posterior().iter().sum();
        assert!((total - 1.0).abs() < 1e-9, "后验和应归一为 1，total={total}");
        assert_eq!(m.observed_turns(), 10);
        // 历史有界
        for _ in 0..40 {
            m.observe_kind(EnemyActionKind::Attack, "x".to_string());
        }
        assert!(m.history.len() <= 32, "历史应有界");
    }

    #[test]
    fn all_attacks_favor_aggressive() {
        let mut m = EnemyModel::new();
        for _ in 0..10 {
            m.observe(use_skill(), "光之冲击".to_string());
        }
        let t = m.tendency();
        assert_eq!(t.primary, TacticalStyle::Aggressive);
        assert!(t.primary_probability > 0.5);
        // 强攻型建议文案非空
        assert!(t.suggestion.contains("强攻"));
    }

    #[test]
    fn all_switches_favor_pivot() {
        let mut m = EnemyModel::new();
        for _ in 0..10 {
            m.observe(switch_pet(), "换人→迪莫".to_string());
        }
        assert_eq!(m.tendency().primary, TacticalStyle::Pivot);
    }

    #[test]
    fn all_resonance_only_favor_sweeper() {
        // Other 档似然最高为 sweeper(1.5)，与 Flutter 语义一致（蓄力/非攻击动作）。
        let mut m = EnemyModel::new();
        for _ in 0..10 {
            m.observe(
                BattleAction::ResonanceOnly,
                "仅共鸣".to_string(),
            );
        }
        assert_eq!(m.tendency().primary, TacticalStyle::Sweeper);
    }

    #[test]
    fn confidence_thresholds() {
        let mut m = EnemyModel::new();
        assert_eq!(m.tendency().confidence, TendencyConfidence::Low);
        for i in 0..3 {
            m.observe(use_skill(), format!("a{i}"));
            assert_eq!(m.tendency().confidence, TendencyConfidence::Low);
        }
        for i in 0..3 {
            m.observe(use_skill(), format!("m{i}"));
        }
        assert_eq!(m.tendency().confidence, TendencyConfidence::Medium);
        for _ in 0..1 {
            m.observe(use_skill(), "h".to_string());
        }
        assert_eq!(m.tendency().confidence, TendencyConfidence::High);
    }

    #[test]
    fn reset_clears_everything() {
        let mut m = EnemyModel::new();
        for _ in 0..8 {
            m.observe(use_skill(), "a".to_string());
        }
        m.reset();
        assert_eq!(m.observed_turns(), 0);
        for p in m.posterior() {
            assert!((p - 0.2).abs() < 1e-9);
        }
    }
}
