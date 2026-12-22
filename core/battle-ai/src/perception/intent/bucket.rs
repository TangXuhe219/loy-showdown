//! 动作桶（A1~A11）与技能→桶映射表（规划稿 v1.5 §2.5 砍定；2026-10-17 用户拍板
//! 聚能单列 A11）。
//!
//! 实际实现效果：
//! - [ActionBucket]：|A|=11 行为语义桶，索引 0..11 固定（跨端统计对齐用；
//!   A1~A10 索引不变，A11 追加在末尾）；
//! - [SkillBucketTable]：编译期内嵌 `data/skill_buckets.json`（由
//!   `tools/ml/gen_skill_buckets.py` 生成，**生成物禁手改**），运行时按
//!   技能 id → uid → 名称 三键解析；**通用特殊技能「聚能」= A11**（引擎内建、
//!   不在 skills 表，故解析器保留名称兜底）；未知技能落 [ActionBucket::Other]（L1-019 不猜）；
//! - [observed_distribution]：观测窗口 → 全 11 桶经验分布（**含零频桶**——
//!   第一轮 B-12 纪律："没上 B/没换人"以零频入账）。
//!
//! 近似债（L1-019）：效果族 v1 由描述文本确定性解析（全量引擎效果族注册表未接入）；
//! 映射表 `report.a10_gate` 随表交付（A10 占比 >15% 触发效果族补全/桶表重议）。

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// |A| = 11（2026-10-17 用户拍板：聚能单列 A11；变更 = 标定自变量变更，触发全量重标定）。
pub const BUCKET_COUNT: usize = 11;

/// 行为语义桶（§2.5 表 A1~A11）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
pub enum ActionBucket {
    /// A1 高伤攻击（physical/magical ∧ power ≥ power_med）
    #[serde(rename = "A1")]
    HighDamage,
    /// A2 速攻/先制（伤害类 ∧ is_swift ∨ priority>0）
    #[serde(rename = "A2")]
    Swift,
    /// A3 负面状态/印记（施加于技能目标）
    #[serde(rename = "A3")]
    NegativeStatus,
    /// A4 自造条件/展开（印记叠层/形态/技能重排）
    #[serde(rename = "A4")]
    SetupBucket,
    /// A5 增益/buff（施法方正面强化）
    #[serde(rename = "A5")]
    Buff,
    /// A6 削能/封锁
    #[serde(rename = "A6")]
    EnergyDenial,
    /// A7 回复/防御
    #[serde(rename = "A7")]
    Recovery,
    /// A8 天气/环境
    #[serde(rename = "A8")]
    Weather,
    /// A9 换人（动作级桶）
    #[serde(rename = "A9")]
    SwitchPet,
    /// A10 其他（兜底；**禁止并入任何语义桶**；聚能已单列 A11）
    #[serde(rename = "A10")]
    Other,
    /// A11 聚能/能量补充（通用特殊技能单列——战略资源动作与战术技能不同层）
    #[serde(rename = "A11")]
    Refill,
}

impl ActionBucket {
    pub const ALL: [ActionBucket; BUCKET_COUNT] = [
        ActionBucket::HighDamage,
        ActionBucket::Swift,
        ActionBucket::NegativeStatus,
        ActionBucket::SetupBucket,
        ActionBucket::Buff,
        ActionBucket::EnergyDenial,
        ActionBucket::Recovery,
        ActionBucket::Weather,
        ActionBucket::SwitchPet,
        ActionBucket::Other,
        ActionBucket::Refill,
    ];

    pub fn index(self) -> usize {
        match self {
            ActionBucket::HighDamage => 0,
            ActionBucket::Swift => 1,
            ActionBucket::NegativeStatus => 2,
            ActionBucket::SetupBucket => 3,
            ActionBucket::Buff => 4,
            ActionBucket::EnergyDenial => 5,
            ActionBucket::Recovery => 6,
            ActionBucket::Weather => 7,
            ActionBucket::SwitchPet => 8,
            ActionBucket::Other => 9,
            ActionBucket::Refill => 10,
        }
    }

    pub fn from_index(i: usize) -> Option<Self> {
        Self::ALL.get(i).copied()
    }

    /// 诊断/日志用短码（"A1"…"A11"）。
    pub fn code(self) -> &'static str {
        match self {
            ActionBucket::HighDamage => "A1",
            ActionBucket::Swift => "A2",
            ActionBucket::NegativeStatus => "A3",
            ActionBucket::SetupBucket => "A4",
            ActionBucket::Buff => "A5",
            ActionBucket::EnergyDenial => "A6",
            ActionBucket::Recovery => "A7",
            ActionBucket::Weather => "A8",
            ActionBucket::SwitchPet => "A9",
            ActionBucket::Other => "A10",
            ActionBucket::Refill => "A11",
        }
    }
}

#[derive(Debug, Deserialize)]
struct SkillBucketFile {
    version: u32,
    by_uid: HashMap<String, ActionBucket>,
    #[serde(default)]
    by_name: HashMap<String, ActionBucket>,
    #[serde(default)]
    by_game_skill_id: HashMap<String, ActionBucket>,
    #[serde(default)]
    report: serde_json::Value,
}

/// 技能→桶映射表（生成物，随 crate 编译内嵌）。
pub struct SkillBucketTable {
    file: SkillBucketFile,
}

impl SkillBucketTable {
    /// 内嵌表（P0 骨架唯一来源；生成器 `--check` 保鲜）。
    pub fn embedded() -> Self {
        Self::from_json(include_str!("../../data/skill_buckets.json"))
            .expect("内嵌 skill_buckets.json 非法（生成物损坏？重跑 gen_skill_buckets.py）")
    }

    pub fn from_json(text: &str) -> Result<Self, serde_json::Error> {
        Ok(Self { file: serde_json::from_str(text)? })
    }

    pub fn version(&self) -> u32 {
        self.file.version
    }

    /// 生成器报告（A10 占比 / 双命中统计——交付门指标）。
    pub fn report(&self) -> &serde_json::Value {
        &self.file.report
    }

    pub fn len(&self) -> usize {
        self.file.by_uid.len()
    }

    pub fn is_empty(&self) -> bool {
        self.file.by_uid.is_empty()
    }

    /// 三键解析：id（客户端透传，通常为 uid 或 game id）→ uid → 名称 → A10。
    pub fn resolve(&self, id: &str, uid: Option<&str>, name: Option<&str>) -> ActionBucket {
        if !id.is_empty() {
            if let Some(b) = self.file.by_uid.get(id) {
                return *b;
            }
            if let Some(b) = self.file.by_game_skill_id.get(id) {
                return *b;
            }
        }
        if let Some(uid) = uid {
            if let Some(b) = self.file.by_uid.get(uid) {
                return *b;
            }
        }
        if let Some(name) = name {
            if let Some(b) = self.file.by_name.get(name) {
                return *b;
            }
        }
        // 通用特殊技能「聚能」不在 skills 表（引擎内建 runtime skill）：
        // 名称 / 游戏 id 双兜底，确保协议施放事件落 A11 而非 A10。
        // 2026-12-23：id 族补全（官方 IsCollectEnergySkill 认 7000010/30/40/50）。
        if matches!(id, "7000010" | "7000030" | "7000040" | "7000050") || name == Some("聚能") {
            return ActionBucket::Refill;
        }
        ActionBucket::Other
    }
}

/// 动作 → 桶（UseSkill 走技能表；SwitchPet=A9；ResonanceOnly / Wait=A10）。
pub fn action_bucket(
    state: &BattleState,
    side_idx: usize,
    action: &BattleAction,
    table: &SkillBucketTable,
) -> ActionBucket {
    match action {
        BattleAction::UseSkill { skill_index, .. } => state
            .sides
            .get(side_idx)
            .map(|side| side.current_pet().runtime_skills())
            .map(|skills| {
                skills
                    .get(*skill_index)
                    .map(|spec| table.resolve(&spec.id, None, Some(&spec.name)))
                    .unwrap_or(ActionBucket::Other)
            })
            .unwrap_or(ActionBucket::Other),
        BattleAction::SwitchPet { .. } => ActionBucket::SwitchPet,
        BattleAction::ResonanceOnly => ActionBucket::Other,
        // 等待（眩晕时的空动作）：非技能、非换人 → Other 桶（不新增桶位，
        // 保持 10 桶经验分布维度不变）。
        BattleAction::Wait => ActionBucket::Other,
    }
}

/// 观测窗口 → 全 10 桶经验分布（含零频；空窗口返回全零）。
pub fn observed_distribution(buckets: &[ActionBucket]) -> [f64; BUCKET_COUNT] {
    let mut out = [0.0; BUCKET_COUNT];
    if buckets.is_empty() {
        return out;
    }
    for b in buckets {
        out[b.index()] += 1.0;
    }
    let n = buckets.len() as f64;
    for v in out.iter_mut() {
        *v /= n;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_table_loads_and_covers_all_skills() {
        let t = SkillBucketTable::embedded();
        assert_eq!(t.len(), 584, "skills.json 全量技能数");
        assert!(!t.is_empty());
        // 代表性抽样：过山车=自造条件/展开；背袭（低威力伤害）落兜底或 A1 皆可但不得 panic
        assert_eq!(t.resolve("", None, Some("过山车")), ActionBucket::SetupBucket);
        assert_eq!(t.resolve("", None, Some("聚能")), ActionBucket::Refill, "聚能单列 A11");
        assert_eq!(t.resolve("7000010", None, None), ActionBucket::Refill, "聚能通用 id → A11");
        let _ = t.resolve("", None, Some("背袭"));
        assert_eq!(t.resolve("", None, Some("不存在的技能")), ActionBucket::Other);
    }

    #[test]
    fn report_exposes_a10_gate() {
        let t = SkillBucketTable::embedded();
        let gate = &t.report()["a10_gate"];
        assert!(gate["threshold"].as_f64().unwrap() > 0.0);
        assert!(t.report()["a10_ratio"].as_f64().is_some());
    }

    #[test]
    fn observed_distribution_keeps_zero_freq_buckets() {
        let d = observed_distribution(&[ActionBucket::HighDamage, ActionBucket::HighDamage, ActionBucket::SwitchPet]);
        assert!((d.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        assert!((d[ActionBucket::HighDamage.index()] - 2.0 / 3.0).abs() < 1e-12);
        assert_eq!(d[ActionBucket::Buff.index()], 0.0, "零频桶必须在分布中占位");
        assert_eq!(observed_distribution(&[]).iter().sum::<f64>(), 0.0);
    }
}
