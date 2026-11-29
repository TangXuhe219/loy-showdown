//! 协议伤害账（ADR-423 D1）——**本局已观测伤害**的单源聚合。
//!
//! ---------------------------------------------------------------------------
//! 为什么需要
//! ---------------------------------------------------------------------------
//! `et=4` 伤害行（`faint::PerformEvent.sync[].damage`）早在 ADR-102 就已解析，但只流向
//! 「信念观测」与回合记录**文字**；浮窗技能格没有任何通道拿到「这一招实际打了多少」。
//! 后果（用户 2026-11-27 实机问题 1）：「伤害时有时无」——预估链（引擎预览）任一环缺失，
//! 技能格就只剩「—」，而协议里明明有真值。
//!
//! ADR-423 D1 把「实际伤害」升为一等展示：本模块是**唯一聚合实现**（L1-016），
//! Windows（TS）与 Android（Kotlin）都只消费它经 FFI / 事件载荷送达的 JSON，
//! 禁止各自从 `sync[]` 二次聚合（否则一格一个口径）。
//!
//! ---------------------------------------------------------------------------
//! 口径（与 `faint::PetSyncInfo` 文档同源）
//! ---------------------------------------------------------------------------
//! - **damage = 未截断真伤害**（`f11` 优先、0/缺失回落 `f13`）——不是实扣血量；
//!   击杀段 `hp_change` 被 0 下限钳制（= 剩余血），用它当伤害会少算溢出。
//! - **hp_after = 权威绝对值**（0..=99999），同组取**最后一段**（逐段递减）。
//! - 一帧内同 `(skill, actor, target)` 的多条 et=4 = 同一施放的连击/追打段 ⇒ **合计**。
//! - 跨帧（同技能下一次施放）另起一行，按 `round` 分期；`latest_by_skill` 取最新一行。
//! - 只认 `et=4` 且块内确有 damage 的行；零伤害（0）如实记录（`total_damage = 0` 且
//!   `hits > 0` 表示「观测到但没打出伤害」，与「没观测到」= 无行，语义不同）。
//!
//! 纪律：纯逻辑层（零平台依赖、零 panic）；不猜侧别（`actor_slot` 原样透传，侧别由
//! 消费端按簇槽编码 `<400` 我方 / `>=400` 敌方 判别）。

use crate::faint::PerformEvent;

/// 一条**施放级**伤害观测（同帧同技能同攻方同目标的多段已合计）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ObservedDamage {
    /// 技能 id（协议表空间；`et=4` 的 `f6.f3` ÷100）。
    pub skill_id: Option<u64>,
    /// 施放者槽位编码（`1..6` 我方 / `401..406` 敌方；原样，不判侧）。
    pub actor_slot: Option<u64>,
    /// 受击方簇 id（`sync.target`；即 `f12.f2[*].f1`）。
    pub target_cluster: Option<u64>,
    /// 观测回合（`shared.last_turn` 的提示值；None = 无回合证据，不猜）。
    pub round: Option<u32>,
    /// 本施放合计真伤害（多段之和，未截断）。
    pub damage: u64,
    /// 受击方最终 HP（同组最后一段 `hp_after`；None = 协议未带）。
    pub hp_after: Option<u64>,
    /// 命中段数（1 = 单段；N = 连击 N 段）。
    pub hits: u32,
    /// 帧级序号（`BattlePerformCmd.f5`；去重锚 + 离线对表锚）。
    pub packet_index: u64,
    /// 观测时刻（毫秒；None = 帧钟缺失）。
    pub at_ms: Option<u64>,
}

impl ObservedDamage {
    /// 去重身份（同帧重放 ⇒ 同键；新施放 ⇒ 新键）。
    ///
    /// **必须含 `at_ms`**：`packet_index` 是**帧内**序号——`0x13f3` 的容器 `f5` 实测恒为 1
    /// （证据局），若只按 (packet, skill, actor, target, round, damage, hits) 判别，两次
    /// 数值巧合相同的施放会被吞掉一次。帧钟（pcap ts，毫秒）足以区分两帧（批窗口 50ms）。
    #[allow(clippy::type_complexity)]
    fn identity(
        &self,
    ) -> (
        u64,
        Option<u64>,
        Option<u64>,
        Option<u64>,
        Option<u32>,
        u64,
        u32,
        Option<u64>,
    ) {
        (
            self.packet_index,
            self.skill_id,
            self.actor_slot,
            self.target_cluster,
            self.round,
            self.damage,
            self.hits,
            self.at_ms,
        )
    }
}

/// 从一帧表演事件聚合出施放级伤害行（**纯函数**，不持状态 —— 可直接单测）。
///
/// 分组键 = `(skill_id, actor_slot, target_cluster)`；`round`/`at_ms` 由调用方注入
/// （协议层不知道回合号，不猜）。
pub fn frame_damage_records(
    events: &[PerformEvent],
    round: Option<u32>,
    at_ms: Option<u64>,
) -> Vec<ObservedDamage> {
    let mut out: Vec<ObservedDamage> = Vec::new();
    for ev in events.iter().filter(|e| e.event_type == 4) {
        let mut frame_damage: Option<u64> = None;
        let mut frame_hp_after: Option<u64> = None;
        let mut target: Option<u64> = None;
        let mut segments: u32 = 0;
        for sync in &ev.sync {
            if let Some(d) = sync.damage {
                frame_damage = Some(frame_damage.unwrap_or(0) + d);
                segments += 1;
            }
            if let Some(hp) = sync.hp_after {
                frame_hp_after = Some(hp);
            }
            if target.is_none() {
                target = sync.target;
            }
        }
        let Some(damage) = frame_damage else {
            continue; // 无 damage 字段的 et=4（纯血量快照）不入伤害账——不猜。
        };
        let key = (ev.skill_id, ev.actor_slot, target);
        if let Some(row) = out
            .iter_mut()
            .find(|r| (r.skill_id, r.actor_slot, r.target_cluster) == key)
        {
            row.damage = row.damage.saturating_add(damage);
            row.hits = row.hits.saturating_add(segments.max(1));
            if frame_hp_after.is_some() {
                row.hp_after = frame_hp_after;
            }
            continue;
        }
        out.push(ObservedDamage {
            skill_id: ev.skill_id,
            actor_slot: ev.actor_slot,
            target_cluster: target,
            round,
            damage,
            hp_after: frame_hp_after,
            hits: segments.max(1),
            packet_index: ev.packet_index,
            at_ms,
        });
    }
    out
}

/// 本局伤害账（滚动累积 + 幂等）。
///
/// 幂等：同一帧被重复投递（缓存重放 / 双流重复）时按行身份去重，不重复计数。
#[derive(Debug, Clone, Default)]
pub struct DamageLedger {
    rows: Vec<ObservedDamage>,
    #[allow(clippy::type_complexity)]
    seen: Vec<(
        u64,
        Option<u64>,
        Option<u64>,
        Option<u64>,
        Option<u32>,
        u64,
        u32,
        Option<u64>,
    )>,
}

impl DamageLedger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear(&mut self) {
        self.rows.clear();
        self.seen.clear();
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    pub fn rows(&self) -> &[ObservedDamage] {
        &self.rows
    }

    /// 应用一帧记录；返回**新增行数**（0 = 全为重复/空）。
    pub fn apply(&mut self, records: Vec<ObservedDamage>) -> usize {
        let mut added = 0;
        for rec in records {
            let id = rec.identity();
            if self.seen.contains(&id) {
                continue;
            }
            self.seen.push(id);
            self.rows.push(rec);
            added += 1;
        }
        added
    }

    /// 按技能取**最新一条**（round 大者优先、同轮按 at_ms 大者）。
    ///
    /// 语义 = 「这一招上一次实际打了多少」；无观测 = None（消费端据此不显示，不冒充）。
    pub fn latest_by_skill(&self) -> Vec<ObservedDamage> {
        let mut out: Vec<ObservedDamage> = Vec::new();
        for row in &self.rows {
            let Some(sid) = row.skill_id else { continue };
            match out.iter().position(|r| r.skill_id == Some(sid)) {
                None => out.push(row.clone()),
                Some(i) => {
                    let cur = &out[i];
                    let newer = match (row.round, cur.round) {
                        (Some(a), Some(b)) if a != b => a > b,
                        _ => row.at_ms.unwrap_or(0) >= cur.at_ms.unwrap_or(0),
                    };
                    if newer {
                        out[i] = row.clone();
                    }
                }
            }
        }
        out
    }

    /// 消费面 JSON（camelCase，与桌面协议接缝既有载荷风格一致）：
    ///
    /// ```json
    /// {"total":3,"rows":[{"skillId":7130130,"actorSlot":402,"targetCluster":1,
    ///   "round":3,"damage":296,"hpAfter":0,"hits":4,"packetIndex":74,"atMs":1795803656329}],
    ///  "latest":[ ...同结构，按技能最新一条... ]}
    /// ```
    pub fn to_json(&self) -> String {
        fn row_json(r: &ObservedDamage) -> serde_json::Value {
            serde_json::json!({
                "skillId": r.skill_id,
                "actorSlot": r.actor_slot,
                "targetCluster": r.target_cluster,
                "round": r.round,
                "damage": r.damage,
                "hpAfter": r.hp_after,
                "hits": r.hits,
                "packetIndex": r.packet_index,
                "atMs": r.at_ms,
            })
        }
        let rows: Vec<serde_json::Value> = self.rows.iter().map(row_json).collect();
        let latest: Vec<serde_json::Value> = self.latest_by_skill().iter().map(row_json).collect();
        serde_json::json!({
            "total": self.rows.len(),
            "rows": rows,
            "latest": latest,
        })
        .to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::faint::PetSyncInfo;

    fn ev(skill: Option<u64>, actor: Option<u64>, damage: Option<u64>, hp_after: Option<u64>, target: Option<u64>) -> PerformEvent {
        PerformEvent {
            event_type: 4,
            index: 0,
            ordinal: 0,
            packet_index: 74,
            skill_id: skill,
            actor_slot: actor,
            actor_side: None,
            actor_player_id: None,
            target_side: None,
            target_cluster: None,
            dead: None,
            sync: vec![PetSyncInfo {
                target,
                hp_change: None,
                hp_after,
                damage,
                overflow: None,
                energy_delta: None,
                energy_after: None,
                buff_id: None,
                stack_change: None,
                stack_result: None,
            }],
            effect: None,
            change: None,
            revive: None,
            supply: None,
            resonance: None,
            pet_id: None,
            skill_bar: Vec::new(),
            weather: None,
        }
    }

    /// 一帧内多段连击 → 合计（ADR-102 的 296×4 形态）。
    #[test]
    fn multi_hit_frame_sums_to_one_cast_row() {
        let events = vec![
            ev(Some(7_130_130), Some(402), Some(296), Some(73), Some(1)),
            ev(Some(7_130_130), Some(402), Some(296), Some(0), Some(1)),
            ev(Some(7_130_130), Some(402), Some(296), Some(0), Some(1)),
            ev(Some(7_130_130), Some(402), Some(296), Some(0), Some(1)),
        ];
        let recs = frame_damage_records(&events, Some(3), Some(1_000));
        assert_eq!(recs.len(), 1, "同技能同攻方同目标合成一行");
        assert_eq!(recs[0].damage, 296 * 4);
        assert_eq!(recs[0].hits, 4);
        assert_eq!(recs[0].hp_after, Some(0), "hp_after 取最后一段");
        assert_eq!(recs[0].round, Some(3));
    }

    /// 多目标（AoE）/ 多技能 → 各自成行；无 damage 的 et=4 不入账。
    #[test]
    fn groups_per_target_and_skips_damageless() {
        let events = vec![
            ev(Some(7_000_001), Some(1), Some(100), Some(50), Some(401)),
            ev(Some(7_000_001), Some(1), Some(80), Some(20), Some(402)),
            ev(Some(7_000_002), Some(1), None, Some(10), Some(401)),
        ];
        let recs = frame_damage_records(&events, None, None);
        assert_eq!(recs.len(), 2, "按目标分行；无 damage 的行跳过");
        assert_eq!((recs[0].target_cluster, recs[0].damage), (Some(401), 100));
        assert_eq!((recs[1].target_cluster, recs[1].damage), (Some(402), 80));
    }

    /// 幂等：同一批记录重复投递只入账一次；`latest_by_skill` 按技能取最新。
    #[test]
    fn ledger_is_idempotent_and_latest_wins() {
        let mut ledger = DamageLedger::new();
        let mut first = ev(Some(7_130_130), Some(402), Some(100), Some(200), Some(1));
        first.packet_index = 10;
        let a = frame_damage_records(&[first], Some(1), Some(1_000));
        assert_eq!(ledger.apply(a.clone()), 1);
        assert_eq!(ledger.apply(a), 0, "重复投递不重复计数");

        let mut second = ev(Some(7_130_130), Some(402), Some(150), Some(50), Some(1));
        second.packet_index = 11;
        let b = frame_damage_records(&[second], Some(2), Some(2_000));
        assert_eq!(ledger.apply(b), 1);
        let latest = ledger.latest_by_skill();
        assert_eq!(latest.len(), 1);
        assert_eq!(latest[0].damage, 150, "同技能取回合更新的一条");
        let json = ledger.to_json();
        assert!(json.contains("\"skillId\":7130130"));
        assert!(json.contains("\"latest\""));
        assert!(json.contains("\"total\":2"));
    }

    /// ★ 帧身份：`0x13f3` 的 `packet_index` 实测恒为 1（证据局），两帧**数值巧合相同**的
    /// 施放必须各计一次——身份含 `at_ms`，不能只按 (packet, skill, …, damage) 判重。
    #[test]
    fn identical_values_in_different_frames_are_distinct() {
        let mut a = ev(Some(7_130_130), Some(402), Some(296), Some(73), Some(1));
        a.packet_index = 1;
        let mut b = ev(Some(7_130_130), Some(402), Some(296), Some(73), Some(1));
        b.packet_index = 1;
        let mut ledger = DamageLedger::new();
        assert_eq!(ledger.apply(frame_damage_records(&[a], Some(2), Some(1_000))), 1);
        assert_eq!(
            ledger.apply(frame_damage_records(&[b], Some(2), Some(1_050))),
            1,
            "不同帧（at_ms 不同）的同值施放必须各计一次"
        );
        assert_eq!(ledger.rows().len(), 2);
        // 但同帧同值的重复投递仍幂等。
        let mut c = ev(Some(7_130_130), Some(402), Some(296), Some(73), Some(1));
        c.packet_index = 1;
        assert_eq!(ledger.apply(frame_damage_records(&[c], Some(2), Some(1_050))), 0);
    }
}
