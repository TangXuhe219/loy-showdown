//! 奉献层数累计（DBT-PROTO-077 · 2026-11-20 实机对表收敛；ADR-433 修订 2026-11-30）。
//!
//! 实机口径（`ledger_1795162710631_191992_1`，用户报值 vs 协议逐回合累加五项全中）：
//! - 游戏内显示的 `×N` = **本局累计获得层数**，不是当前 buff 瞬时层，也不是本回合增量；
//! - ★ ADR-433 修订：`×N` 的协议真源 = **base 族 `206400x0` 的 `sync.stack_result`**
//!   （绝对值，与游戏显示逐回合吻合）；`2017245x` 实例族的 ADD/REMOVE 只回答「用了几次」，
//!   降为 fallback（详见 `devotion_buff::devotion_base_kind`）；
//! - 实例族（fallback）：`left_round=1` 的独立实例内，按 `ADD/CHANGE` 的**正向 stack 增量**
//!   累加；`REMOVE` 只清当前实例，不回退累计；
//! - 例：连击第 6 回合 `ADD stack=1 → CHANGE stack=2` 记 2 层（画面显示 2）。
//!
//! 用途：给 `BattleSide.devotions` / 面板/军师提供协议真值层数；纯逻辑、零 IO。
//!
//! ✅ 符合 L1-016（单一实现）、L1-019（只认事件字段，不猜）

use std::collections::{BTreeMap, BTreeSet};

use crate::buff_state::{CHANGE_ADD, CHANGE_CHANGE, CHANGE_REMOVE};
use crate::devotion_buff::{devotion_base_kind, is_devotion_buff};
use crate::faint::PerformEvent;

/// 奉献累计器：当前实例层（key = target 簇 + buff id）+ 本局累计总量。
///
/// - `totals`（key = buff id）：跨侧全局累计（对表/探针口径）；
/// - `totals_by_target`（key = target 簇 + buff id）：**按承受方簇**累计，供面板按侧聚合
///   （ADR-390：协议层数 → `BattleSide.devotions`；侧别由消费端用 roster/簇主证据映射）；
/// - `base_totals`（key = target 簇 + 类型名）：base 族 `206400x0` 的累计绝对值（真源）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DevotionCounter {
    current: BTreeMap<(u64, u64), i64>,
    totals: BTreeMap<u64, i64>,
    totals_by_target: BTreeMap<(u64, u64), i64>,
    base_totals: BTreeMap<(u64, &'static str), i64>,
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
        self.base_totals.clear();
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
    /// 映射到侧后再聚合（不在此处猜侧别，L1-019）。
    ///
    /// ★ 2026-12-01（本局账本实证：target1 与 target3 各带同一队伍级绝对值，前端相加
    /// 得吸血 9，真值 5+4 取最大 = 5）：**聚合口径按族别不同**——base 族是队伍级
    /// 绝对值（同一时刻挂一个簇），同侧多簇必须取 **max**；实例族是「获得次数」，
    /// 同侧多簇 **sum** 才等于本局总授予次数。`targets_json` 用 `base` 字段标出每行
    /// 哪些类型来自 base，消费端据此分流（`devotionAggregate.ts`）。
    pub fn totals_by_target(&self) -> &BTreeMap<(u64, u64), i64> {
        &self.totals_by_target
    }

    /// base 族累计（真源）：`(target 簇, 类型名) → 累计层数`（协议 `stack_result` 绝对值）。
    pub fn base_totals(&self) -> &BTreeMap<(u64, &'static str), i64> {
        &self.base_totals
    }

    /// 某承受方簇的 base 累计（未出现 = 0）。
    pub fn base_total(&self, target: u64, kind: &str) -> i64 {
        self.base_totals
            .get(&(target, kind))
            .copied()
            .unwrap_or(0)
    }

    /// 面板/引擎注入载荷（ADR-390）：
    /// `{"targets":[{"target":401,"devotions":{"power":1,"combo":2},"base":["power"]}, ...]}`。
    ///
    /// 取值优先级：**base 族累计（游戏内 ×N 真源）> 实例族累计（fallback）**；只输出已识别
    /// 的 5 类奉献且累计 >0；target 升序（稳定载荷，前端内容级去重）。
    ///
    /// `base`（2026-12-01 新增）：该行里**来自 base 族**的类型名列表（空则不带键）。
    /// 消费端聚合必须分流：base 类型同侧取 max（队伍级绝对值），实例类型同侧求和
    /// （获得次数）。旧消费端忽略该键不会崩，但会退回相加口径（可能重复计数）。
    pub fn targets_json(&self) -> String {
        use crate::devotion_buff::devotion_buff_kind;
        let mut by_target: BTreeMap<u64, BTreeMap<&'static str, i64>> = BTreeMap::new();
        let mut base_kinds: BTreeMap<u64, BTreeSet<&'static str>> = BTreeMap::new();
        // ① 实例族（fallback；base 帧尚未到达时用）。
        for ((target, buff_id), total) in &self.totals_by_target {
            if *total <= 0 {
                continue;
            }
            let Some(kind) = devotion_buff_kind(*buff_id) else {
                continue;
            };
            by_target.entry(*target).or_default().insert(kind.as_str(), *total);
        }
        // ② base 族（真源）覆盖同 target 同类型，并登记类型来源。
        for ((target, kind), total) in &self.base_totals {
            if *total <= 0 {
                continue;
            }
            by_target.entry(*target).or_default().insert(*kind, *total);
            base_kinds.entry(*target).or_default().insert(*kind);
        }
        let targets: Vec<serde_json::Value> = by_target
            .into_iter()
            .map(|(target, devotions)| {
                let base = base_kinds.get(&target);
                let mut row = serde_json::json!({ "target": target, "devotions": devotions });
                if let Some(base) = base.filter(|b| !b.is_empty()) {
                    row["base"] = serde_json::json!(base.iter().copied().collect::<Vec<_>>());
                }
                row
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
            let change_type = effect.change_type.unwrap_or(0);
            // ★ ADR-433 D2 修订（2026-11-30 事故局逐帧核对）：`206400x0` base 族的
            // `stack_result` 是**累计层数绝对值**，与游戏内 ×N 逐回合吻合（第 15 回合
            // 威力 6/连击 4/中毒 3/能耗 2）。取「单调取大」——REMOVE/回退不撤销已获得层数。
            if let Some(kind) = devotion_base_kind(effect.effect_id) {
                if let Some(next) = event
                    .sync
                    .iter()
                    .find(|sync| sync.buff_id == Some(effect.effect_id))
                    .and_then(|sync| sync.stack_result)
                {
                    let key = (effect.target.unwrap_or(0), kind.as_str());
                    let next = i64::try_from(next).unwrap_or(i64::MAX);
                    if next > self.base_totals.get(&key).copied().unwrap_or(0) {
                        self.base_totals.insert(key, next);
                        applied += 1;
                    }
                }
                continue;
            }
            // ① 实例族（2017245x，fallback）：REMOVE 帧的 `buff_info` **常缺席**（实机形状 =
            // `buff=None` + 同帧 `sync=[buff=20172450 chg=0 res=0]`）。旧实现整条跳过
            // ⇒ `current` 永不清 ⇒ 下一次 ADD `stack=1` 时 `prev=1`、增量 0 ⇒ 卡在 ×1。
            //
            // 键取 `sync` 首个 f14（与 ADD 路径的 `buff.buff_id` 同源；证据帧两者相等，
            // 但「恒等」未被证明，故 sync 优先、`effect_id`(f3) 兜底）。累计器逻辑不动。
            let (buff_id, stack) = match effect.buff.as_ref() {
                Some(buff) => (buff.buff_id, Some(buff.stacks)),
                None if change_type == CHANGE_REMOVE => {
                    let buff_id = event
                        .sync
                        .iter()
                        .find_map(|sync| sync.buff_id)
                        .unwrap_or(effect.effect_id);
                    (buff_id, None)
                }
                None => continue,
            };
            if self.apply_change(effect.target.unwrap_or(0), buff_id, change_type, stack) {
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
        assert!(c.base_totals().is_empty(), "base 族累计也必须随局清");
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
        assert!(
            row401.get("base").is_none(),
            "纯实例族的行不带 base 键（消费端按求和口径）"
        );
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
    fn reproduces_live_round_18_and_20() {        // 实机账本 ledger_1795162710631_191992_1 的累加点（用户报值 round18/20）。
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

    /// ADR-433 D2：REMOVE 帧 `buff_info` 缺席（实机帧形状）时取 `sync.buff_id`，
    /// `ADD → REMOVE → ADD` 必须累到 2（旧实现第一次 REMOVE 被整条跳过 ⇒ 卡在 1）。
    #[test]
    fn perform_remove_without_buff_info_uses_sync_buff_id() {
        use crate::faint::{
            PerformBuffInfo, PerformEffect, PerformEvent, PetSyncInfo,
        };

        fn event(
            change_type: u64,
            buff: Option<PerformBuffInfo>,
            sync_buff_id: Option<u64>,
        ) -> PerformEvent {
            PerformEvent {
                event_type: 2,
                index: 0,
                ordinal: 0,
                packet_index: 1,
                skill_id: None,
                actor_slot: None,
                actor_side: None,
                actor_player_id: None,
                target_side: None,
                target_cluster: None,
                dead: None,
                sync: sync_buff_id
                    .map(|id| PetSyncInfo {
                        target: Some(1),
                        hp_change: None,
                        hp_after: None,
                        damage: None,
                        overflow: None,
                        energy_delta: None,
                        energy_after: None,
                        buff_id: Some(id),
                        stack_change: None,
                        stack_result: None,
                    })
                    .into_iter()
                    .collect(),
                effect: Some(PerformEffect {
                    effect_id: POWER,
                    change_type: Some(change_type),
                    effect_base: None,
                    actor: Some(1),
                    target: Some(1),
                    buff,
                    perform_type: None,
                }),
                change: None,
                revive: None,
                supply: None,
                resonance: None,
                pet_id: None,
                skill_bar: Vec::new(),
                weather: None,
            }
        }

        let add = PerformBuffInfo {
            buff_id: POWER,
            stacks: 1,
            category: None,
            left_round: Some(1),
            hidden: false,
            append_round: None,
        };
        // 实机 raw：ADD 带 buff_info；REMOVE 无 buff_info、sync 带 f14。
        let add_event = event(CHANGE_ADD, Some(add.clone()), None);
        let remove_event = event(CHANGE_REMOVE, None, Some(POWER));

        let mut c = DevotionCounter::new();
        assert_eq!(c.apply_perform(&[add_event.clone(), remove_event.clone()]), 2);
        assert_eq!(c.total(POWER), 1);
        // 第二次飞断：REMOVE 后 current 已清 ⇒ 新实例 ADD 必须再 +1（旧实现恒 0 增量）。
        assert_eq!(c.apply_perform(&[add_event, remove_event]), 2);
        assert_eq!(c.total(POWER), 2);

        // REMOVE 无 sync 时回落 effect_id（f3）——本帧 effect_id 与 buff id 同值。
        let mut c2 = DevotionCounter::new();
        c2.apply_perform(&[event(CHANGE_ADD, Some(add.clone()), None)]);
        c2.apply_perform(&[event(CHANGE_REMOVE, None, None)]);
        c2.apply_perform(&[event(CHANGE_ADD, Some(add), None)]);
        assert_eq!(
            c2.total(POWER),
            2,
            "REMOVE 回落 effect_id 后 current 必须清空，下一次 ADD 再 +1"
        );
    }

    /// ADR-433 D2 修订：×N 真源 = base 族 `206400x0` 的 `stack_result`（绝对值）。
    ///
    /// 事故局第 15 回合：power base 累计 6（用户报 ×6），而实例族只有 5 次使用——
    /// 旧「实例累加」口径差 1；base 族逐回合与游戏显示吻合。
    #[test]
    fn base_family_stack_is_the_game_display_total() {
        use crate::faint::{PerformEffect, PerformEvent, PetSyncInfo};

        fn base_event(target: u64, id: u64, change_type: u64, stack: i64) -> PerformEvent {
            PerformEvent {
                event_type: 2,
                index: 0,
                ordinal: 0,
                packet_index: 1,
                skill_id: None,
                actor_slot: None,
                actor_side: None,
                actor_player_id: None,
                target_side: None,
                target_cluster: None,
                dead: None,
                sync: vec![PetSyncInfo {
                    target: Some(target),
                    hp_change: None,
                    hp_after: None,
                    damage: None,
                    overflow: None,
                    energy_delta: None,
                    energy_after: None,
                    buff_id: Some(id),
                    stack_change: Some(1),
                    stack_result: Some(u64::try_from(stack).unwrap_or(0)),
                }],
                effect: Some(PerformEffect {
                    effect_id: id,
                    change_type: Some(change_type),
                    effect_base: None,
                    actor: Some(target),
                    target: Some(target),
                    buff: None,
                    perform_type: None,
                }),
                change: None,
                revive: None,
                supply: None,
                resonance: None,
                pet_id: None,
                skill_bar: Vec::new(),
                weather: None,
            }
        }

        let mut c = DevotionCounter::new();
        // power base：ADD 1 → CHANGE 2..6（逐回合单调上升）。
        for (ct, n) in [
            (CHANGE_ADD, 1_i64),
            (CHANGE_CHANGE, 2),
            (CHANGE_CHANGE, 3),
            (CHANGE_CHANGE, 4),
            (CHANGE_CHANGE, 5),
            (CHANGE_CHANGE, 6),
        ] {
            assert_eq!(c.apply_perform(&[base_event(402, 20640010, ct, n)]), 1);
        }
        assert_eq!(c.base_total(402, "power"), 6);
        let v: serde_json::Value =
            serde_json::from_str(&c.targets_json()).expect("targets_json 必须是合法 JSON");
        assert_eq!(
            v["targets"][0]["devotions"]["power"].as_i64(),
            Some(6),
            "游戏内 ×N = base 累计绝对值（不是实例使用次数 5）"
        );
        assert_eq!(
            v["targets"][0]["base"],
            serde_json::json!(["power"]),
            "2026-12-01：base 类型必须标注来源（消费端据此取 max 而非相加）"
        );

        // REMOVE/回退不撤销已获得层数（单调取大）。
        assert_eq!(c.apply_perform(&[base_event(402, 20640010, CHANGE_REMOVE, 0)]), 0);
        assert_eq!(c.base_total(402, "power"), 6);

        // base 与实例族并存时，base 覆盖同 target 同类型。
        let mut d = DevotionCounter::new();
        for _ in 0..5 {
            d.apply_change(402, POWER, CHANGE_ADD, Some(1));
            d.apply_change(402, POWER, CHANGE_REMOVE, None);
        }
        assert_eq!(d.total(POWER), 5, "实例族 fallback = 使用次数");
        d.apply_perform(&[base_event(402, 20640010, CHANGE_CHANGE, 6)]);
        let v: serde_json::Value =
            serde_json::from_str(&d.targets_json()).expect("targets_json 必须是合法 JSON");
        assert_eq!(
            v["targets"][0]["devotions"]["power"].as_i64(),
            Some(6),
            "base 真源覆盖实例 fallback"
        );
    }
}
