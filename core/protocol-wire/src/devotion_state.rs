//! 奉献层数累计（DBT-PROTO-077 · 2026-11-20 实机对表收敛）。
//!
//! 实机口径（`ledger_1795162710631_191992_1`，用户报值 vs 协议逐回合累加五项全中）：
//! - 游戏内显示的 `×N` = **本局累计获得层数**，不是当前 buff 瞬时层，也不是本回合增量；
//! - 每个 buff 实例（`left_round=1`）内，按 `ADD/CHANGE` 的**正向 stack 增量**累加；
//! - `REMOVE` 只清当前实例，不回退累计；
//! - 例：连击第 6 回合 `ADD stack=1 → CHANGE stack=2` 记 2 层（画面显示 2）。
//!
//! 用途：给 `BattleSide.devotions` / 面板/军师提供协议真值层数；纯逻辑、零 IO。
//!
//! ✅ 符合 L1-016（单一实现）、L1-019（只认事件字段，不猜）

use std::collections::BTreeMap;

use crate::buff_state::{CHANGE_ADD, CHANGE_CHANGE, CHANGE_REMOVE};
use crate::devotion_buff::is_devotion_buff;
use crate::faint::PerformEvent;

/// 奉献累计器：当前实例层（key = target 簇 + buff id）+ 本局累计总量。
///
/// - `totals`（key = buff id）：跨侧全局累计（对表/探针口径）；
/// - `totals_by_target`（key = target 簇 + buff id）：**按承受方簇**累计，供面板按侧聚合
///   （ADR-390：协议层数 → `BattleSide.devotions`；侧别由消费端用 roster/簇主证据映射）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DevotionCounter {
    current: BTreeMap<(u64, u64), i64>,
    totals: BTreeMap<u64, i64>,
    totals_by_target: BTreeMap<(u64, u64), i64>,
}

impl DevotionCounter {
    pub fn new() -> Self {
        Self::default()
    }

    /// 清空（新局/换钥）。
    pub fn reset(&mut self) {
        self.current.clear();
        self.totals.clear();
        self.totals_by_target.clear();
    }

    /// 本局累计层数（游戏内 `×N` 口径）。
    pub fn total(&self, buff_id: u64) -> i64 {
        self.totals.get(&buff_id).copied().unwrap_or(0)
    }

    /// 全部累计（按 buff id 升序；只含出现过的奉献 id）。
    pub fn totals(&self) -> &BTreeMap<u64, i64> {
        &self.totals
    }

    /// 按承受方簇的累计（key = target 簇 + buff id；只含出现过的组合）。
    ///
    /// 同一 `buff_id` 在不同 target 下分别累计；消费端按 roster/簇主证据把 target
    /// 映射到侧后再求和（不在此处猜侧别，L1-019）。
    pub fn totals_by_target(&self) -> &BTreeMap<(u64, u64), i64> {
        &self.totals_by_target
    }

    /// 面板/引擎注入载荷（ADR-390）：
    /// `{"targets":[{"target":401,"devotions":{"power":1,"combo":2}}, ...]}`。
    ///
    /// 只输出已识别的 5 类奉献且累计 >0；target 升序（稳定载荷，前端内容级去重）。
    pub fn targets_json(&self) -> String {
        use crate::devotion_buff::devotion_buff_kind;
        let mut by_target: BTreeMap<u64, serde_json::Map<String, serde_json::Value>> =
            BTreeMap::new();
        for ((target, buff_id), total) in &self.totals_by_target {
            if *total <= 0 {
                continue;
            }
            let Some(kind) = devotion_buff_kind(*buff_id) else {
                continue;
            };
            by_target
                .entry(*target)
                .or_default()
                .insert(kind.as_str().to_string(), serde_json::json!(total));
        }
        let targets: Vec<serde_json::Value> = by_target
            .into_iter()
            .map(|(target, devotions)| {
                serde_json::json!({ "target": target, "devotions": devotions })
            })
            .collect();
        serde_json::json!({ "targets": targets }).to_string()
    }

    /// 一条 buff_change（`op` = 1 ADD / 2 CHANGE / 3 REMOVE；`stack` = 变化后层数）。
    ///
    /// 返回是否改动了任何状态；非奉献 id 直接忽略（调用方无需预过滤）。
    pub fn apply_change(
        &mut self,
        target: u64,
        buff_id: u64,
        op: u64,
        stack: Option<i64>,
    ) -> bool {
        if !is_devotion_buff(buff_id) {
            return false;
        }
        let key = (target, buff_id);
        match op {
            CHANGE_REMOVE => self.current.remove(&key).is_some(),
            CHANGE_ADD | CHANGE_CHANGE => {
                let Some(next) = stack else {
                    return false;
                };
                if next <= 0 {
                    return self.current.remove(&key).is_some();
                }
                let prev = self.current.get(&key).copied().unwrap_or(0).max(0);
                let delta = (next - prev).max(0);
                if delta > 0 {
                    *self.totals.entry(buff_id).or_insert(0) += delta;
                    *self.totals_by_target.entry(key).or_insert(0) += delta;
                }
                self.current.insert(key, next);
                delta > 0
            }
            _ => false,
        }
    }

    /// 应用一帧表演事件里的 `et=2` buff_change；返回实际入账的条数。
    pub fn apply_perform(&mut self, events: &[PerformEvent]) -> usize {
        let mut applied = 0usize;
        for event in events {
            if event.event_type != 2 {
                continue;
            }
            let Some(effect) = event.effect.as_ref() else {
                continue;
            };
            let Some(buff) = effect.buff.as_ref() else {
                continue;
            };
            if self.apply_change(
                effect.target.unwrap_or(0),
                buff.buff_id,
                effect.change_type.unwrap_or(0),
                Some(buff.stacks),
            ) {
                applied += 1;
            }
        }
        applied
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::devotion_buff::DevotionBuffKind;
    use crate::devotion_buff::devotion_buff_kind;

    const POWER: u64 = 20172450;
    const COMBO: u64 = 20172460;
    const POISON: u64 = 20172470;
    const ENERGY: u64 = 20172480;
    const LIFESTEAL: u64 = 20172490;

    #[test]
    fn add_then_change_accumulates_increments() {
        let mut c = DevotionCounter::new();
        c.apply_change(1, COMBO, CHANGE_ADD, Some(1));
        c.apply_change(1, COMBO, CHANGE_CHANGE, Some(2));
        assert_eq!(c.total(COMBO), 2, "ADD1→CHANGE2 记 2 层（实机第 6 回合）");
        c.apply_change(1, COMBO, CHANGE_REMOVE, None);
        assert_eq!(c.total(COMBO), 2, "REMOVE 不回退累计");
    }

    #[test]
    fn new_instance_after_remove_accumulates_again() {
        let mut c = DevotionCounter::new();
        for _ in 0..3 {
            c.apply_change(1, POISON, CHANGE_ADD, Some(1));
            c.apply_change(1, POISON, CHANGE_REMOVE, None);
        }
        assert_eq!(c.total(POISON), 3, "三个回合各获得 1 层 = 3");
    }

    #[test]
    fn lower_stack_does_not_subtract_total() {
        let mut c = DevotionCounter::new();
        c.apply_change(1, ENERGY, CHANGE_ADD, Some(3));
        c.apply_change(1, ENERGY, CHANGE_CHANGE, Some(1));
        assert_eq!(c.total(ENERGY), 3, "层数下降不回退已获得量");
    }

    #[test]
    fn per_target_instances_are_separate() {
        let mut c = DevotionCounter::new();
        c.apply_change(401, POWER, CHANGE_ADD, Some(2));
        c.apply_change(402, POWER, CHANGE_ADD, Some(1));
        assert_eq!(c.total(POWER), 3);
        // ADR-390：按 target 累计也必须分开（面板按侧聚合的输入）。
        assert_eq!(c.totals_by_target().get(&(401, POWER)).copied(), Some(2));
        assert_eq!(c.totals_by_target().get(&(402, POWER)).copied(), Some(1));
    }

    #[test]
    fn reset_clears_per_target_totals() {
        let mut c = DevotionCounter::new();
        c.apply_change(1, COMBO, CHANGE_ADD, Some(2));
        c.reset();
        assert!(c.totals().is_empty());
        assert!(c.totals_by_target().is_empty());
    }

    #[test]
    fn targets_json_groups_by_target_and_kind() {
        let mut c = DevotionCounter::new();
        c.apply_change(401, POWER, CHANGE_ADD, Some(1));
        c.apply_change(401, COMBO, CHANGE_ADD, Some(2));
        c.apply_change(1, POISON, CHANGE_ADD, Some(2));
        let v: serde_json::Value =
            serde_json::from_str(&c.targets_json()).expect("targets_json 必须是合法 JSON");
        let targets = v["targets"].as_array().expect("targets 数组");
        assert_eq!(targets.len(), 2, "两个承受方簇各一行");
        let row401 = targets
            .iter()
            .find(|t| t["target"].as_u64() == Some(401))
            .expect("401 行");
        assert_eq!(row401["devotions"]["power"].as_i64(), Some(1));
        assert_eq!(row401["devotions"]["combo"].as_i64(), Some(2));
        let row1 = targets
            .iter()
            .find(|t| t["target"].as_u64() == Some(1))
            .expect("1 行");
        assert_eq!(row1["devotions"]["poison"].as_i64(), Some(2));
    }

    #[test]
    fn non_devotion_ids_are_ignored() {
        let mut c = DevotionCounter::new();
        assert!(!c.apply_change(1, 20640010, CHANGE_ADD, Some(1)));
        assert!(c.totals().is_empty());
    }

    #[test]
    fn reproduces_live_round_18_and_20() {
        // 实机账本 ledger_1795162710631_191992_1 的累加点（用户报值 round18/20）。
        let mut c = DevotionCounter::new();
        // R1/R5 中毒各 1
        for _ in 0..2 {
            c.apply_change(1, POISON, CHANGE_ADD, Some(1));
            c.apply_change(1, POISON, CHANGE_REMOVE, None);
        }
        // R6 连击 ADD1→CHANGE2；R9/R10 各 1
        c.apply_change(1, COMBO, CHANGE_ADD, Some(1));
        c.apply_change(1, COMBO, CHANGE_CHANGE, Some(2));
        c.apply_change(1, COMBO, CHANGE_REMOVE, None);
        c.apply_change(1, COMBO, CHANGE_ADD, Some(1));
        c.apply_change(1, COMBO, CHANGE_REMOVE, None);
        c.apply_change(1, COMBO, CHANGE_ADD, Some(1));
        c.apply_change(1, COMBO, CHANGE_REMOVE, None);
        // R7/R8/R9 吸血
        for _ in 0..3 {
            c.apply_change(1, LIFESTEAL, CHANGE_ADD, Some(1));
            c.apply_change(1, LIFESTEAL, CHANGE_REMOVE, None);
        }
        // R11 威力
        c.apply_change(1, POWER, CHANGE_ADD, Some(1));
        c.apply_change(1, POWER, CHANGE_REMOVE, None);
        // R16/R17 能耗
        for _ in 0..2 {
            c.apply_change(1, ENERGY, CHANGE_ADD, Some(1));
            c.apply_change(1, ENERGY, CHANGE_REMOVE, None);
        }
        assert_eq!(c.total(POISON), 2);
        assert_eq!(c.total(COMBO), 4);
        assert_eq!(c.total(LIFESTEAL), 3);
        assert_eq!(c.total(POWER), 1);
        assert_eq!(c.total(ENERGY), 2);
        // R20 能耗再 +1
        c.apply_change(1, ENERGY, CHANGE_ADD, Some(1));
        c.apply_change(1, ENERGY, CHANGE_REMOVE, None);
        assert_eq!(c.total(ENERGY), 3);
        // 名称映射也锁一下（20172470 就是中毒）
        assert_eq!(devotion_buff_kind(POISON), Some(DevotionBuffKind::Poison));
    }
}
