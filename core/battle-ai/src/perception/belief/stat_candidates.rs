//! 观测六维候选约束（`observed_stat_candidates/v1` · ADR-478 I2 / ADR-504）。
//!
//! ## 当前实际实现效果
//! - **来源**：宿主会话的敌方配置信念解集（`enemy_beliefs` = 伤害 / 六维 total / 先手
//!   三个观测通道经 `battle_core::belief_observation` 序贯收窄得到的 `NatureSolution`
//!   集合）；本模块只做「纯数据投影 + 确定性规范化」，不读隐藏真值、不重算反解。
//! - **投影**：`from_solutions` 调 `damage_core::stat_reverse::nature_solutions_to_stat_candidates`
//!   把整只解集展开为逐维 `(iv, nature_direction)` 候选，映射为可序列化 wire 类型
//!   （用于 `AdvisorBeliefSetup` 与主窗→Worker 的 `AdvisorSessionSnapshot` 瞬时通道）。
//! - **规范化**：每维候选按 `(iv, direction)` 升序去重；`by_stat` 按 `ObservedStatKind`
//!   枚举序排列、只保留非空维；全空 ⇒ `from_solutions` 返回 `None`（无证据）。
//! - **消费**：`build_belief_snapshot_with_stat_candidates` 用 `narrow_stat_interval_by_candidates`
//!   把候选 hull 并入面板合法区间（ADR-478 I2；只收窄不扩域，空交集/空候选显式降级）。
//!
//! 合规：✅ L1-016（转换/编码单点）/ L1-018（属性值仍由引擎公式映射）/ L1-019（空候选/
//! 矛盾显式降级不猜）/ L1-020（无视觉来源）；ADR-140 / ADR-179 observed 口径。

use serde::{Deserialize, Serialize};

use damage_core::stat_reverse::{
    nature_solutions_to_stat_candidates, NatureDirection, NatureSolution, StatCandidate,
};
use damage_core::StatType;

/// 契约版本（字段形态变化必须升版本）。
pub const OBSERVED_STAT_CANDIDATES_SCHEMA: &str = "observed_stat_candidates/v1";

/// 六维标识（与 `StatType` / `STAT_ORDER` 同序；wire 名 snake_case）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObservedStatKind {
    Hp,
    Attack,
    MagicAttack,
    Defense,
    MagicDefense,
    Speed,
}

impl ObservedStatKind {
    pub const ALL: [ObservedStatKind; 6] = [
        ObservedStatKind::Hp,
        ObservedStatKind::Attack,
        ObservedStatKind::MagicAttack,
        ObservedStatKind::Defense,
        ObservedStatKind::MagicDefense,
        ObservedStatKind::Speed,
    ];

    pub const fn to_stat_type(self) -> StatType {
        match self {
            ObservedStatKind::Hp => StatType::Hp,
            ObservedStatKind::Attack => StatType::Attack,
            ObservedStatKind::MagicAttack => StatType::MagicAttack,
            ObservedStatKind::Defense => StatType::Defense,
            ObservedStatKind::MagicDefense => StatType::MagicDefense,
            ObservedStatKind::Speed => StatType::Speed,
        }
    }

    pub const fn from_stat_type(stat: StatType) -> Self {
        match stat {
            StatType::Hp => ObservedStatKind::Hp,
            StatType::Attack => ObservedStatKind::Attack,
            StatType::MagicAttack => ObservedStatKind::MagicAttack,
            StatType::Defense => ObservedStatKind::Defense,
            StatType::MagicDefense => ObservedStatKind::MagicDefense,
            StatType::Speed => ObservedStatKind::Speed,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            ObservedStatKind::Hp => "hp",
            ObservedStatKind::Attack => "attack",
            ObservedStatKind::MagicAttack => "magic_attack",
            ObservedStatKind::Defense => "defense",
            ObservedStatKind::MagicDefense => "magic_defense",
            ObservedStatKind::Speed => "speed",
        }
    }
}

/// 该维的性格方向（wire 形态；与 `damage_core::stat_reverse::NatureDirection` 同义）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObservedNatureDirection {
    Up,
    Neutral,
    Down,
}

impl ObservedNatureDirection {
    pub const fn to_damage(self) -> NatureDirection {
        match self {
            ObservedNatureDirection::Up => NatureDirection::Up,
            ObservedNatureDirection::Neutral => NatureDirection::Neutral,
            ObservedNatureDirection::Down => NatureDirection::Down,
        }
    }

    pub const fn from_damage(d: NatureDirection) -> Self {
        match d {
            NatureDirection::Up => ObservedNatureDirection::Up,
            NatureDirection::Neutral => ObservedNatureDirection::Neutral,
            NatureDirection::Down => ObservedNatureDirection::Down,
        }
    }
}

/// 单维候选 `(iv, 该维性格方向)`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct ObservedStatCandidate {
    pub iv: i32,
    pub direction: ObservedNatureDirection,
}

/// 敌方单槽的观测候选约束（`slot` 为敌方槽位下标 0..n）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObservedSlotStatCandidates {
    pub slot: usize,
    /// 非空维的候选列表（按 `ObservedStatKind` 枚举序；每维按 `(iv, direction)` 升序去重）。
    pub by_stat: Vec<(ObservedStatKind, Vec<ObservedStatCandidate>)>,
}

impl ObservedSlotStatCandidates {
    /// 由整只解集构建（空解集 / 全维无可行 iv ⇒ `None`，无证据不产空约束）。
    pub fn from_solutions(slot: usize, solutions: &[NatureSolution]) -> Option<Self> {
        if solutions.is_empty() {
            return None;
        }
        let dims = nature_solutions_to_stat_candidates(solutions);
        let mut by_stat: Vec<(ObservedStatKind, Vec<ObservedStatCandidate>)> = Vec::new();
        for (idx, kind) in ObservedStatKind::ALL.iter().enumerate() {
            if dims[idx].is_empty() {
                continue;
            }
            let cands: Vec<ObservedStatCandidate> = dims[idx]
                .iter()
                .map(|c| ObservedStatCandidate {
                    iv: c.iv,
                    direction: ObservedNatureDirection::from_damage(c.direction),
                })
                .collect();
            by_stat.push((*kind, cands));
        }
        if by_stat.is_empty() {
            None
        } else {
            Some(Self { slot, by_stat })
        }
    }

    /// 转回 damage-core 候选（按 `ObservedStatKind` 枚举序；空维跳过）。
    pub fn to_damage_candidates(&self) -> Vec<(StatType, Vec<StatCandidate>)> {
        let mut sorted: Vec<&(ObservedStatKind, Vec<ObservedStatCandidate>)> =
            self.by_stat.iter().collect();
        sorted.sort_by_key(|(kind, _)| *kind);
        sorted
            .into_iter()
            .filter(|(_, list)| !list.is_empty())
            .map(|(kind, list)| {
                let cands = list
                    .iter()
                    .map(|c| StatCandidate {
                        iv: c.iv,
                        direction: c.direction.to_damage(),
                    })
                    .collect();
                (kind.to_stat_type(), cands)
            })
            .collect()
    }
}

/// 从宿主信念解集集合投影（wasm/ffi 会话共用单点）：`entries` = `(side, slot, solutions)`。
///
/// 只收 `side == opp_side` 且 `solutions` 非空的条目；按槽升序返回（只读、确定性）。
pub fn observed_stat_candidates_from_solutions<'a, I>(
    opp_side: usize,
    entries: I,
) -> Vec<ObservedSlotStatCandidates>
where
    I: IntoIterator<Item = (usize, usize, Option<&'a [NatureSolution]>)>,
{
    let mut out = Vec::new();
    for (side, slot, solutions) in entries {
        if side != opp_side {
            continue;
        }
        if let Some(sols) = solutions {
            if let Some(sc) = ObservedSlotStatCandidates::from_solutions(slot, sols) {
                out.push(sc);
            }
        }
    }
    out.sort_by_key(|sc| sc.slot);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use damage_core::NatureModifier;

    fn solution(
        nature: NatureModifier,
        per_stat: [Vec<i32>; 6],
    ) -> NatureSolution {
        NatureSolution {
            nature,
            per_stat_ivs: per_stat,
        }
    }

    #[test]
    fn from_solutions_projects_and_orders() {
        let sol = solution(
            NatureModifier::new(Some(StatType::MagicAttack), Some(StatType::Defense)),
            [
                vec![0],
                vec![0],
                vec![42, 48],
                vec![0],
                vec![54],
                vec![0],
            ],
        );
        let slot = ObservedSlotStatCandidates::from_solutions(1, &[sol]).expect("有候选");
        assert_eq!(slot.slot, 1);
        let kinds: Vec<_> = slot.by_stat.iter().map(|(k, _)| *k).collect();
        assert_eq!(kinds, ObservedStatKind::ALL.to_vec());
        let magic = slot
            .by_stat
            .iter()
            .find(|(k, _)| *k == ObservedStatKind::MagicAttack)
            .map(|(_, v)| v.clone())
            .unwrap();
        assert_eq!(
            magic,
            vec![
                ObservedStatCandidate { iv: 42, direction: ObservedNatureDirection::Up },
                ObservedStatCandidate { iv: 48, direction: ObservedNatureDirection::Up },
            ]
        );
        let defense = slot
            .by_stat
            .iter()
            .find(|(k, _)| *k == ObservedStatKind::Defense)
            .map(|(_, v)| v.clone())
            .unwrap();
        assert_eq!(
            defense,
            vec![ObservedStatCandidate { iv: 0, direction: ObservedNatureDirection::Down }]
        );
        let damage = slot.to_damage_candidates();
        assert_eq!(damage.len(), 6);
        assert_eq!(damage[2].0, StatType::MagicAttack);
        assert_eq!(damage[2].1.len(), 2);
    }

    #[test]
    fn from_solutions_empty_is_none() {
        assert!(ObservedSlotStatCandidates::from_solutions(0, &[]).is_none());
        let empty_dims = solution(NatureModifier::neutral(), Default::default());
        assert!(ObservedSlotStatCandidates::from_solutions(0, &[empty_dims]).is_none());
    }

    #[test]
    fn serde_roundtrip_preserves_wire_shape() {
        let sol = solution(
            NatureModifier::neutral(),
            [vec![42], vec![0], vec![0], vec![0], vec![0], vec![48]],
        );
        let slot = ObservedSlotStatCandidates::from_solutions(2, &[sol]).unwrap();
        let json = serde_json::to_string(&slot).unwrap();
        assert!(json.contains("\"slot\":2"));
        assert!(json.contains("\"by_stat\""));
        assert!(!json.contains("\"schema_version\""));
        let back: ObservedSlotStatCandidates = serde_json::from_str(&json).unwrap();
        assert_eq!(back, slot);
        let round = serde_json::to_string(&back).unwrap();
        assert_eq!(round, json);
    }

    #[test]
    fn from_solutions_entries_filters_side_and_sorts_slots() {
        let sols_a = [solution(
            NatureModifier::neutral(),
            [vec![0], vec![42], vec![0], vec![0], vec![0], vec![0]],
        )];
        let sols_b = [solution(
            NatureModifier::neutral(),
            [vec![0], vec![0], vec![42], vec![0], vec![0], vec![0]],
        )];
        let entries = vec![
            (0usize, 0usize, Some(sols_a.as_slice())),
            (1usize, 2usize, Some(sols_b.as_slice())),
            (1usize, 0usize, Some(sols_a.as_slice())),
            (1usize, 1usize, None),
        ];
        let out = observed_stat_candidates_from_solutions(1, entries);
        let slots: Vec<usize> = out.iter().map(|sc| sc.slot).collect();
        assert_eq!(slots, vec![0, 2], "只收 opp_side，按槽升序");
        assert!(observed_stat_candidates_from_solutions(3, Vec::new()).is_empty());
    }
}
