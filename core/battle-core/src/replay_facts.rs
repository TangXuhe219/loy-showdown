//! 对局回放事实（`replay_facts/v1`）——**ADR-333 P2** 的单一实现。
//!
//! ## 这个模块解决什么
//!
//! 回放要能跨端（Android / Windows / Web）看到「这一局每一回合发生了什么」。此前只有
//! **影子帧**（引擎推进 + 真值校准，ADR-143），引擎缺陷会污染回放；本模块只承载
//! **协议观测到的事实**，不驱动引擎、不派生伤害（映射 ADR-333 D3）。
//!
//! 三端只做两件事：把采集层解析出的 `TurnFact` 喂进来（[`ReplayFacts::ingest`]），
//! 以及把结果 JSON 上传/下载。解析与序列化唯一实现（L1-016 / L1-012）。
//!
//! ## 设计约束
//!
//! - **只记变化**：`hp` 只含本回合发生变化的槽位（协议本身也是增量下发），避免每回合
//!   全表 12 只 ⇒ 单局体积可控（实测上限见 [`MAX_BYTES`]）；
//! - **如实拒收**：回合号非正 / 回退 / 重复 / 越界一律返回 [`IngestError`]，由调用方
//!   计数上报（L1-019 禁静默丢弃）；`dropped` 字段如实说出「有多少条没进快照」；
//! - **不猜**：未观测的在场位（`Option`）序列化为 `null`，回放端显示「未知」而不是 0 号位；
//! - **幂等**：同一回合重复 ingest 只记一次（采集端重解历史帧是常态）。
//!
//! ## 与其它模块的分工
//!
//! - `battle_core::protocol_apply`：把事实**应用到**引擎 `BattleState`（闸 1 比对用）；
//! - 本模块：把事实**序列化**成可上传/可回放的紧凑快照（不碰 `BattleState`）；
//! - `battle_core::truth_winner`：由真相判胜负（本模块不判胜负）。

use serde_json::{Value, json};

/// 快照 schema 标识（跨端/跨端工具契约；改语义必须升版本）。
pub const SCHEMA: &str = "replay_facts/v1";
/// 单局回合数上界（协议实战最长 100 回合 + 冗余；超出上限的回合**如实计数丢弃**）。
pub const MAX_TURNS: usize = 200;
/// 单局 JSON 字节上界（服务端同口径做二次校验；超限拒收，不静默截断）。
pub const MAX_BYTES: usize = 64 * 1024;
/// 每回合 HP 变化条目上界（双方 6 槽 × 2 条冗余）。
pub const MAX_HP_ENTRIES_PER_TURN: usize = 24;
/// 每回合阵亡条目上界。
pub const MAX_DEATH_ENTRIES_PER_TURN: usize = 12;
/// 槽位上界（双方各 6 槽，0 基）。
pub const MAX_SLOT: u8 = 5;

/// 侧别（JSON 用 0/1，与 `protocol_apply::Side` 的 index 同口径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Side {
    My,
    Enemy,
}

impl Side {
    pub fn index(self) -> u8 {
        match self {
            Side::My => 0,
            Side::Enemy => 1,
        }
    }

    pub fn from_index(index: u8) -> Option<Self> {
        match index {
            0 => Some(Side::My),
            1 => Some(Side::Enemy),
            _ => None,
        }
    }
}

/// 一个回合的**增量**事实（未观测字段 = `None`，不补默认值）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TurnFact {
    /// 协议回合号（`0x131a` 收束口径）；必须 > 0。
    pub turn: i32,
    /// 我方在场位（0..=5；未观测 = `None`）。
    pub my_on_field: Option<u8>,
    /// 敌方在场位（0..=5；未观测 = `None`）。
    pub enemy_on_field: Option<u8>,
    /// 本回合**变化**的 HP：`(侧, 槽, 当前 HP)`。未变化的槽位不出现。
    pub hp: Vec<(Side, u8, i32)>,
    /// 本回合观测到的最大 HP：`(侧, 槽, 最大 HP)`，来自 `0x131a` 回合帧
    /// `battle_attr[1]`（ADR-256 口径；每回合 1–2 帧、同回合多帧取末写覆盖，
    /// 滞后至多一回合）。与 `hp`（回合内执行同步的**变化**增量）口径不同：
    /// 本字段是**本回合可见锚定槽的全量观测**。只含锚定到已知槽位的簇；
    /// 我方仅在场位可见（协议形态）。**旧语料无此字段 = 未采集**（反序列化
    /// 缺省为空，消费方保持自身推导值，不猜——L1-019）。加法可选字段，schema 保持 v1。
    pub hp_max: Vec<(Side, u8, i32)>,
    /// 本回合新阵亡的槽位。
    pub deaths: Vec<(Side, u8)>,
}

/// 拒收原因（逐条如实上报，供采集端计数，不聚合、不吞掉）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IngestError {
    /// 回合号非正（`<= 0` = 未观测）。
    TurnNotPositive,
    /// 回合号回退（会话被判重开，后续归属全错）。
    TurnRegressed { from: i32, to: i32 },
    /// 同一回合重复喂入（幂等跳过）。
    Duplicate { turn: i32 },
    /// 槽位越界（协议给了超出现有队伍的索引）。
    SlotOutOfRange { side: Side, slot: u8 },
    /// 回合条目或 HP 条目超上限。
    Overflow,
}

/// 一局回放事实快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplayFacts {
    battle_id: String,
    platform: String,
    captured_at: String,
    turns: Vec<TurnFact>,
    /// 因 [`IngestError`] 被拒的条数（如实暴露，不静默）。
    dropped: u32,
    /// 上一回合的**累计**阵亡集合（`ingest_snapshot` 做差用；`ingest` 路径不更新）。
    prev_dead: std::collections::BTreeSet<(u8, u8)>,
}

impl ReplayFacts {
    /// 新建（`battle_id` 空串 = 未定，仍可累积但服务端会拒收——由调用方保证非空）。
    pub fn new(battle_id: impl Into<String>, platform: impl Into<String>, captured_at: impl Into<String>) -> Self {
        Self {
            battle_id: battle_id.into(),
            platform: platform.into(),
            captured_at: captured_at.into(),
            turns: Vec::new(),
            dropped: 0,
            prev_dead: std::collections::BTreeSet::new(),
        }
    }

    /// 用**累计快照**喂一回合（采集侧主入口；ADR-333 P2b）。
    ///
    /// 与 [`Self::ingest`] 的区别：入参是「截至该回合的累计阵亡集合」，本方法在**此处单点**
    /// 做差得到「本回合新增阵亡」，各宿主（Windows / Android）不再各写一份 diff（L1-016）。
    /// `hp` 为**本回合变化的槽位**（采集侧按需给；给全量也只会让体积变大，语义仍正确）。
    ///
    /// 幂等/回退/越界规则与 [`Self::ingest`] 完全一致（内部走同一路径）。
    pub fn ingest_snapshot(
        &mut self,
        turn: i32,
        my_on_field: Option<u8>,
        enemy_on_field: Option<u8>,
        hp: &[(u8, u8, i32)],
        dead_cumulative: &[(u8, u8)],
    ) -> Result<(), IngestError> {
        self.ingest_snapshot_with_hp_max(turn, my_on_field, enemy_on_field, hp, &[], dead_cumulative)
    }

    /// [`Self::ingest_snapshot`] 的扩展入参版：额外携带本回合观测到的**最大 HP**
    /// （`0x131a battle_attr[1]`；空切片 = 未采集，与旧调用方语义完全一致）。
    pub fn ingest_snapshot_with_hp_max(
        &mut self,
        turn: i32,
        my_on_field: Option<u8>,
        enemy_on_field: Option<u8>,
        hp: &[(u8, u8, i32)],
        hp_max: &[(u8, u8, i32)],
        dead_cumulative: &[(u8, u8)],
    ) -> Result<(), IngestError> {
        // 先**显式校验**累计集合：越界条目一律拒收整条快照（不静默过滤——过滤会让
        // 「少了一个阵亡」看起来像数据正常，L1-019）。
        let mut current: std::collections::BTreeSet<(u8, u8)> =
            std::collections::BTreeSet::new();
        for (side_index, slot) in dead_cumulative {
            if *slot > MAX_SLOT {
                self.dropped += 1;
                return Err(IngestError::SlotOutOfRange {
                    side: if *side_index == 0 { Side::My } else { Side::Enemy },
                    slot: *slot,
                });
            }
            if Side::from_index(*side_index).is_none() {
                self.dropped += 1;
                return Err(IngestError::SlotOutOfRange {
                    side: Side::Enemy,
                    slot: *slot,
                });
            }
            current.insert((*side_index, *slot));
        }
        let deaths: Vec<(Side, u8)> = current
            .difference(&self.prev_dead)
            .filter_map(|(side, slot)| Side::from_index(*side).map(|side| (side, *slot)))
            .collect();
        let mut hp_entries: Vec<(Side, u8, i32)> = Vec::with_capacity(hp.len());
        for (side_index, slot, value) in hp {
            let Some(side) = Side::from_index(*side_index) else {
                self.dropped += 1;
                return Err(IngestError::SlotOutOfRange { side: Side::Enemy, slot: *slot });
            };
            hp_entries.push((side, *slot, *value));
        }
        // hpMax 与 hp 同一套越界校验（拒收整条快照，不静默过滤——L1-019）。
        let mut hp_max_entries: Vec<(Side, u8, i32)> = Vec::with_capacity(hp_max.len());
        for (side_index, slot, value) in hp_max {
            let Some(side) = Side::from_index(*side_index) else {
                self.dropped += 1;
                return Err(IngestError::SlotOutOfRange { side: Side::Enemy, slot: *slot });
            };
            hp_max_entries.push((side, *slot, *value));
        }
        let fact = TurnFact {
            turn,
            my_on_field,
            enemy_on_field,
            hp: hp_entries,
            hp_max: hp_max_entries,
            deaths,
        };
        // 先跑通用闸；通过后才推进累计集合（拒收不得污染后续做差）。
        self.ingest(fact)?;
        self.prev_dead = current;
        Ok(())
    }

    /// 喂一回合事实（幂等；失败只计数不写入，返回具体原因）。
    pub fn ingest(&mut self, fact: TurnFact) -> Result<(), IngestError> {
        if fact.turn <= 0 {
            self.dropped += 1;
            return Err(IngestError::TurnNotPositive);
        }
        if let Some(last) = self.turns.last() {
            if fact.turn == last.turn {
                self.dropped += 1;
                return Err(IngestError::Duplicate { turn: fact.turn });
            }
            if fact.turn < last.turn {
                self.dropped += 1;
                return Err(IngestError::TurnRegressed {
                    from: last.turn,
                    to: fact.turn,
                });
            }
        }
        if self.turns.len() >= MAX_TURNS {
            self.dropped += 1;
            return Err(IngestError::Overflow);
        }
        for (side, slot, _) in &fact.hp {
            if *slot > MAX_SLOT {
                self.dropped += 1;
                return Err(IngestError::SlotOutOfRange {
                    side: *side,
                    slot: *slot,
                });
            }
        }
        for (side, slot, _) in &fact.hp_max {
            if *slot > MAX_SLOT {
                self.dropped += 1;
                return Err(IngestError::SlotOutOfRange {
                    side: *side,
                    slot: *slot,
                });
            }
        }
        for (side, slot) in &fact.deaths {
            if *slot > MAX_SLOT {
                self.dropped += 1;
                return Err(IngestError::SlotOutOfRange {
                    side: *side,
                    slot: *slot,
                });
            }
        }
        if fact.hp.len() > MAX_HP_ENTRIES_PER_TURN
            || fact.hp_max.len() > MAX_HP_ENTRIES_PER_TURN
            || fact.deaths.len() > MAX_DEATH_ENTRIES_PER_TURN
        {
            self.dropped += 1;
            return Err(IngestError::Overflow);
        }
        if fact.my_on_field.map(|slot| slot > MAX_SLOT).unwrap_or(false)
            || fact.enemy_on_field.map(|slot| slot > MAX_SLOT).unwrap_or(false)
        {
            self.dropped += 1;
            return Err(IngestError::SlotOutOfRange {
                side: if fact.my_on_field.map(|s| s > MAX_SLOT).unwrap_or(false) {
                    Side::My
                } else {
                    Side::Enemy
                },
                slot: fact.my_on_field.or(fact.enemy_on_field).unwrap_or(0),
            });
        }
        self.turns.push(fact);
        Ok(())
    }

    /// 已记录的回合数。
    pub fn turn_count(&self) -> usize {
        self.turns.len()
    }

    /// 被拒条数（诊断用）。
    pub fn dropped(&self) -> u32 {
        self.dropped
    }

    /// 空快照判定（没有任何回合观测 ⇒ 不值得上传）。
    pub fn is_empty(&self) -> bool {
        self.turns.is_empty()
    }

    /// 序列化为 `replay_facts/v1` JSON（字段顺序固定，便于 golden 比对）。
    pub fn to_json(&self) -> String {
        let turns: Vec<Value> = self
            .turns
            .iter()
            .map(|fact| {
                let mut turn_obj = json!({
                    "turn": fact.turn,
                    "myOnField": fact.my_on_field,
                    "enemyOnField": fact.enemy_on_field,
                    "hp": fact
                        .hp
                        .iter()
                        .map(|(side, slot, hp)| json!([side.index(), slot, hp]))
                        .collect::<Vec<Value>>(),
                    "deaths": fact
                        .deaths
                        .iter()
                        .map(|(side, slot)| json!([side.index(), slot]))
                        .collect::<Vec<Value>>(),
                });
                // 空表不写出：旧语料往返字节不变（golden/体积双口径）；缺省读取 = 未采集。
                if !fact.hp_max.is_empty() {
                    turn_obj["hpMax"] = json!(fact
                        .hp_max
                        .iter()
                        .map(|(side, slot, hp_max)| json!([side.index(), slot, hp_max]))
                        .collect::<Vec<Value>>());
                }
                turn_obj
            })
            .collect();
        json!({
            "schemaVer": SCHEMA,
            "battleId": self.battle_id,
            "platform": self.platform,
            "capturedAt": self.captured_at,
            "dropped": self.dropped,
            "turns": turns,
        })
        .to_string()
    }

    /// JSON 字节数（上传前自检用；与服务端限制同口径）。
    pub fn byte_len(&self) -> usize {
        self.to_json().len()
    }

    /// 反序列化 + **严格校验**（回放消费端与测试共用；任何不合规 ⇒ `Err`）。
    ///
    /// 校验项：`schemaVer` 相等、`battleId` 非空、回合号正且**严格递增**、
    /// 槽位 0..=5、HP/阵亡条目数不超限、回合数不超 [`MAX_TURNS`]。
    pub fn from_json(raw: &str) -> Result<Self, String> {
        let value: Value = serde_json::from_str(raw).map_err(|error| format!("非法 JSON: {error}"))?;
        let obj = value.as_object().ok_or("顶层必须是对象")?;
        let schema = obj.get("schemaVer").and_then(Value::as_str).unwrap_or("");
        if schema != SCHEMA {
            return Err(format!("schemaVer 不匹配: {schema}"));
        }
        let battle_id = obj
            .get("battleId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or("battleId 缺失")?
            .to_string();
        let platform = obj.get("platform").and_then(Value::as_str).unwrap_or("").to_string();
        let captured_at = obj.get("capturedAt").and_then(Value::as_str).unwrap_or("").to_string();
        let dropped = obj.get("dropped").and_then(Value::as_u64).unwrap_or(0).min(u32::MAX as u64) as u32;
        let turns_json = obj.get("turns").and_then(Value::as_array).ok_or("turns 缺失")?;
        if turns_json.len() > MAX_TURNS {
            return Err(format!("回合数超限: {}", turns_json.len()));
        }
        let mut turns: Vec<TurnFact> = Vec::with_capacity(turns_json.len());
        for (index, item) in turns_json.iter().enumerate() {
            let turn_obj = item.as_object().ok_or_else(|| format!("turns[{index}] 非对象"))?;
            let turn = turn_obj
                .get("turn")
                .and_then(Value::as_i64)
                .ok_or_else(|| format!("turns[{index}].turn 缺失"))?;
            if turn <= 0 || turn > i32::MAX as i64 {
                return Err(format!("turns[{index}].turn 非法: {turn}"));
            }
            let turn = turn as i32;
            if let Some(prev) = turns.last() {
                if turn <= prev.turn {
                    return Err(format!("回合号非递增: {} -> {turn}", prev.turn));
                }
            }
            let slot_of = |key: &str| -> Result<Option<u8>, String> {
                match turn_obj.get(key) {
                    None | Some(Value::Null) => Ok(None),
                    Some(Value::Number(number)) => {
                        let slot = number
                            .as_u64()
                            .ok_or_else(|| format!("turns[{index}].{key} 非整数"))?;
                        if slot > MAX_SLOT as u64 {
                            return Err(format!("turns[{index}].{key} 越界: {slot}"));
                        }
                        Ok(Some(slot as u8))
                    }
                    Some(_) => Err(format!("turns[{index}].{key} 类型非法")),
                }
            };
            let my_on_field = slot_of("myOnField")?;
            let enemy_on_field = slot_of("enemyOnField")?;
            let hp_json = turn_obj.get("hp").and_then(Value::as_array).cloned().unwrap_or_default();
            if hp_json.len() > MAX_HP_ENTRIES_PER_TURN {
                return Err(format!("turns[{index}].hp 条目超限"));
            }
            let mut hp = Vec::with_capacity(hp_json.len());
            for entry in &hp_json {
                let arr = entry.as_array().ok_or_else(|| format!("turns[{index}].hp 条目非数组"))?;
                if arr.len() != 3 {
                    return Err(format!("turns[{index}].hp 条目长度非 3"));
                }
                // 侧别先按 u64 判值再收窄：`as u8` 截断会把 256 静默变成 0=我方。
                let side_raw = arr[0].as_u64().ok_or_else(|| format!("turns[{index}].hp 侧别非法"))?;
                if side_raw > 1 {
                    return Err(format!("turns[{index}].hp 侧别越界: {side_raw}"));
                }
                let side = Side::from_index(side_raw as u8)
                    .ok_or_else(|| format!("turns[{index}].hp 侧别越界: {side_raw}"))?;
                let slot = arr[1].as_u64().ok_or_else(|| format!("turns[{index}].hp 槽位非法"))?;
                if slot > MAX_SLOT as u64 {
                    return Err(format!("turns[{index}].hp 槽位越界: {slot}"));
                }
                let hp_raw = arr[2].as_i64().ok_or_else(|| format!("turns[{index}].hp 值非法"))?;
                // i32 边界显式拒收：`as i32` 截断会让越界值伪装成合法真值（L1-019）。
                let hp_value = i32::try_from(hp_raw)
                    .map_err(|_| format!("turns[{index}].hp 值越界: {hp_raw}"))?;
                hp.push((side, slot as u8, hp_value));
            }
            // hpMax：加法可选字段（缺 = 未采集 = 空表）；条目结构与 hp 完全同构。
            let hp_max_json = turn_obj
                .get("hpMax")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if hp_max_json.len() > MAX_HP_ENTRIES_PER_TURN {
                return Err(format!("turns[{index}].hpMax 条目超限"));
            }
            let mut hp_max = Vec::with_capacity(hp_max_json.len());
            for entry in &hp_max_json {
                let arr = entry.as_array().ok_or_else(|| format!("turns[{index}].hpMax 条目非数组"))?;
                if arr.len() != 3 {
                    return Err(format!("turns[{index}].hpMax 条目长度非 3"));
                }
                // 侧别/值域与 hp 同一套防截断校验（同类同修，L2-010）。
                let side_raw =
                    arr[0].as_u64().ok_or_else(|| format!("turns[{index}].hpMax 侧别非法"))?;
                if side_raw > 1 {
                    return Err(format!("turns[{index}].hpMax 侧别越界: {side_raw}"));
                }
                let side = Side::from_index(side_raw as u8)
                    .ok_or_else(|| format!("turns[{index}].hpMax 侧别越界: {side_raw}"))?;
                let slot = arr[1].as_u64().ok_or_else(|| format!("turns[{index}].hpMax 槽位非法"))?;
                if slot > MAX_SLOT as u64 {
                    return Err(format!("turns[{index}].hpMax 槽位越界: {slot}"));
                }
                let hp_max_raw =
                    arr[2].as_i64().ok_or_else(|| format!("turns[{index}].hpMax 值非法"))?;
                let hp_max_value = i32::try_from(hp_max_raw)
                    .map_err(|_| format!("turns[{index}].hpMax 值越界: {hp_max_raw}"))?;
                hp_max.push((side, slot as u8, hp_max_value));
            }
            let deaths_json = turn_obj.get("deaths").and_then(Value::as_array).cloned().unwrap_or_default();
            if deaths_json.len() > MAX_DEATH_ENTRIES_PER_TURN {
                return Err(format!("turns[{index}].deaths 条目超限"));
            }
            let mut deaths = Vec::with_capacity(deaths_json.len());
            for entry in &deaths_json {
                let arr = entry.as_array().ok_or_else(|| format!("turns[{index}].deaths 条目非数组"))?;
                if arr.len() != 2 {
                    return Err(format!("turns[{index}].deaths 条目长度非 2"));
                }
                let side_raw =
                    arr[0].as_u64().ok_or_else(|| format!("turns[{index}].deaths 侧别非法"))?;
                if side_raw > 1 {
                    return Err(format!("turns[{index}].deaths 侧别越界: {side_raw}"));
                }
                let side = Side::from_index(side_raw as u8)
                    .ok_or_else(|| format!("turns[{index}].deaths 侧别越界: {side_raw}"))?;
                let slot = arr[1].as_u64().ok_or_else(|| format!("turns[{index}].deaths 槽位非法"))?;
                if slot > MAX_SLOT as u64 {
                    return Err(format!("turns[{index}].deaths 槽位越界: {slot}"));
                }
                deaths.push((side, slot as u8));
            }
            turns.push(TurnFact {
                turn,
                my_on_field,
                enemy_on_field,
                hp,
                hp_max,
                deaths,
            });
        }
        Ok(Self {
            battle_id,
            platform,
            captured_at,
            turns,
            dropped,
            prev_dead: std::collections::BTreeSet::new(),
        })
    }

    /// 只读回合序列（回放消费端按序重建局面）。
    pub fn turns(&self) -> &[TurnFact] {
        &self.turns
    }

    /// 对局 id（服务端幂等键之一）。
    pub fn battle_id(&self) -> &str {
        &self.battle_id
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fact(turn: i32) -> TurnFact {
        TurnFact {
            turn,
            my_on_field: Some(0),
            enemy_on_field: Some(2),
            hp: vec![(Side::My, 0, 300), (Side::Enemy, 2, 255)],
            hp_max: Vec::new(),
            deaths: Vec::new(),
        }
    }

    /// 正常累积：回合递增、JSON 字段齐备、往返无损。
    #[test]
    fn ingest_and_roundtrip() {
        let mut facts = ReplayFacts::new("2598404597890420310", "windows", "2026-11-10T12:00:00Z");
        for turn in 1..=3 {
            facts.ingest(fact(turn)).unwrap();
        }
        assert_eq!(facts.turn_count(), 3);
        let json = facts.to_json();
        assert!(json.contains("\"schemaVer\":\"replay_facts/v1\""));
        assert!(json.contains("\"myOnField\":0"));
        let parsed = ReplayFacts::from_json(&json).unwrap();
        assert_eq!(parsed.turn_count(), 3);
        assert_eq!(parsed.turns()[1], fact(2));
        assert_eq!(parsed.battle_id(), "2598404597890420310");
    }

    /// hpMax（加法可选字段）：快照入参 → JSON → 反序列化往返无损；
    /// **旧语料（无 hpMax 键）反序列化 = 空表**，空表不写出（旧输出字节不变）。
    #[test]
    fn hp_max_roundtrip_and_legacy_compat() {
        let mut facts = ReplayFacts::new("b1", "windows", "2026-12-19T00:00:00Z");
        facts
            .ingest_snapshot_with_hp_max(
                7,
                Some(0),
                Some(2),
                &[(0, 0, 280)],
                &[(0, 0, 300), (1, 2, 260), (1, 2, 250)],
                &[(1, 3)],
            )
            .unwrap();
        // 同槽重复条目按序保留（消费侧 last-wins，与 hp 约定一致）。
        assert_eq!(
            facts.turns()[0].hp_max,
            vec![(Side::My, 0, 300), (Side::Enemy, 2, 260), (Side::Enemy, 2, 250)]
        );
        let json = facts.to_json();
        assert!(json.contains("\"hpMax\":[[0,0,300],[1,2,260],[1,2,250]]"));
        let parsed = ReplayFacts::from_json(&json).unwrap();
        assert_eq!(parsed.turns()[0], facts.turns()[0]);

        // 旧语料：结构化剥掉每个回合的 hpMax 键（不依赖键序）⇒ 空表（未采集，消费方不猜）。
        let mut legacy_value: Value = serde_json::from_str(&json).unwrap();
        if let Some(turns_arr) = legacy_value.get_mut("turns").and_then(Value::as_array_mut) {
            for turn_obj in turns_arr {
                if let Some(map) = turn_obj.as_object_mut() {
                    map.remove("hpMax");
                }
            }
        }
        let parsed_legacy = ReplayFacts::from_json(&legacy_value.to_string()).unwrap();
        assert!(parsed_legacy.turns()[0].hp_max.is_empty());

        // 空表不写出：无 hpMax 的快照 to_json 不含该键（体积/golden 双口径）。
        let mut empty = ReplayFacts::new("b2", "windows", "");
        empty.ingest(fact(1)).unwrap();
        assert!(!empty.to_json().contains("hpMax"));

        // 越界/超限与 hp 同一套拒收。
        let mut facts2 = ReplayFacts::new("b3", "windows", "");
        assert_eq!(
            facts2.ingest_snapshot_with_hp_max(1, Some(0), None, &[], &[(0, 6, 100)], &[]),
            Err(IngestError::SlotOutOfRange { side: Side::My, slot: 6 })
        );
        let mut too_many_max = fact(1);
        too_many_max.hp_max = (0..(MAX_HP_ENTRIES_PER_TURN as u8 + 1))
            .map(|slot| (Side::My, slot % 6, 1))
            .collect();
        assert_eq!(facts2.ingest(too_many_max), Err(IngestError::Overflow));

        // 防截断拒收（hp/hpMax 同一套）：侧别 256 不得被 `as u8` 静默收成 0=我方；
        // i32 范围外的值不得被 `as i32` 伪装成合法真值。
        let side_trap = json.replace("[[0,0,300]", "[[256,0,300]");
        assert!(ReplayFacts::from_json(&side_trap).is_err());
        let value_trap = json.replace("[1,2,260]", "[1,2,4294967596]");
        assert!(ReplayFacts::from_json(&value_trap).is_err());
        let hp_value_trap = json.replace(
            concat!("\"hp", "\":[[0,0,280]]"),
            concat!("\"hp", "\":[[0,0,4294967596]]"),
        );
        assert!(ReplayFacts::from_json(&hp_value_trap).is_err());
    }

    /// 幂等：同回合重复喂入只记一次，重复条数如实计数。
    #[test]
    fn duplicate_turn_is_idempotent() {
        let mut facts = ReplayFacts::new("1", "android", "");
        facts.ingest(fact(5)).unwrap();
        assert_eq!(facts.ingest(fact(5)), Err(IngestError::Duplicate { turn: 5 }));
        assert_eq!(facts.turn_count(), 1);
        assert_eq!(facts.dropped(), 1);
    }

    /// 回合回退：拒收并留原因（会话重开的指纹，不得静默接受）。
    #[test]
    fn regressed_turn_is_rejected() {
        let mut facts = ReplayFacts::new("1", "android", "");
        facts.ingest(fact(5)).unwrap();
        assert_eq!(
            facts.ingest(fact(4)),
            Err(IngestError::TurnRegressed { from: 5, to: 4 })
        );
        assert_eq!(facts.turn_count(), 1);
    }

    /// 非正回合号 / 越界槽位 / 条目超限一律拒收（不猜、不截断）。
    #[test]
    fn invalid_facts_are_rejected() {
        let mut facts = ReplayFacts::new("1", "android", "");
        assert_eq!(facts.ingest(fact(0)), Err(IngestError::TurnNotPositive));
        let mut out_of_range = fact(1);
        out_of_range.hp = vec![(Side::My, 6, 100)];
        assert_eq!(
            facts.ingest(out_of_range),
            Err(IngestError::SlotOutOfRange { side: Side::My, slot: 6 })
        );
        let mut on_field_out_of_range = fact(1);
        on_field_out_of_range.enemy_on_field = Some(9);
        assert!(matches!(
            facts.ingest(on_field_out_of_range),
            Err(IngestError::SlotOutOfRange { .. })
        ));
        let mut too_many = fact(1);
        too_many.hp = (0..(MAX_HP_ENTRIES_PER_TURN as u8 + 1)).map(|slot| (Side::My, slot % 6, 1)).collect();
        assert_eq!(facts.ingest(too_many), Err(IngestError::Overflow));
        assert_eq!(facts.turn_count(), 0, "全部拒收，不写入");
        assert_eq!(facts.dropped(), 4);
    }

    /// 回合数上限：超出后拒收，已记录的保持完整。
    #[test]
    fn turn_cap_is_enforced() {
        let mut facts = ReplayFacts::new("1", "windows", "");
        for turn in 1..=(MAX_TURNS as i32) {
            facts.ingest(fact(turn)).unwrap();
        }
        assert_eq!(facts.turn_count(), MAX_TURNS);
        assert_eq!(facts.ingest(fact(MAX_TURNS as i32 + 1)), Err(IngestError::Overflow));
        assert_eq!(facts.turn_count(), MAX_TURNS);
    }

    /// 严格解析：schema 不符 / 回合非递增 / 槽位越界 / 数组形状错 ⇒ Err（回放端不猜）。
    #[test]
    fn from_json_is_strict() {
        assert!(ReplayFacts::from_json("not json").is_err());
        assert!(ReplayFacts::from_json(r#"{"schemaVer":"replay_facts/v2","battleId":"1","turns":[]}"#).is_err());
        assert!(ReplayFacts::from_json(r#"{"schemaVer":"replay_facts/v1","battleId":"","turns":[]}"#).is_err());
        // 回合号非递增。
        assert!(
            ReplayFacts::from_json(
                r#"{"schemaVer":"replay_facts/v1","battleId":"1","turns":[{"turn":3,"hp":[],"deaths":[]},{"turn":2,"hp":[],"deaths":[]}]}"#
            )
            .is_err()
        );
        // 槽位越界。
        assert!(
            ReplayFacts::from_json(
                r#"{"schemaVer":"replay_facts/v1","battleId":"1","turns":[{"turn":1,"hp":[[0,6,100]],"deaths":[]}]}"#
            )
            .is_err()
        );
        // 侧别越界。
        assert!(
            ReplayFacts::from_json(
                r#"{"schemaVer":"replay_facts/v1","battleId":"1","turns":[{"turn":1,"hp":[[2,0,100]],"deaths":[]}]}"#
            )
            .is_err()
        );
    }

    /// 未观测在场位序列化为 null（回放端显示「未知」，不能当 0 号位）。
    #[test]
    fn unobserved_on_field_serializes_as_null() {
        let mut facts = ReplayFacts::new("1", "windows", "");
        facts
            .ingest(TurnFact {
                turn: 1,
                my_on_field: None,
                enemy_on_field: None,
                hp: Vec::new(),
                hp_max: Vec::new(),
                deaths: Vec::new(),
            })
            .unwrap();
        let json = facts.to_json();
        assert!(json.contains("\"myOnField\":null"));
        assert!(json.contains("\"enemyOnField\":null"));
    }

    /// 空快照不值得上传（调用方据此跳过，避免制造空记录）。
    #[test]
    fn empty_snapshot_is_empty() {
        assert!(ReplayFacts::new("1", "windows", "").is_empty());
    }

    /// 累计快照入口：阵亡**增量**由本方法单点做差（第 1 回合新增，第 2 回合不重复计）。
    #[test]
    fn snapshot_ingest_diffs_cumulative_deaths() {
        let mut facts = ReplayFacts::new("1", "windows", "");
        // 回合 1：敌 2 号位新阵亡。
        facts
            .ingest_snapshot(1, Some(0), Some(2), &[(0, 0, 300)], &[(1, 2)])
            .unwrap();
        // 回合 2：阵亡集合不变 ⇒ 增量应为空（不得重复记）。
        facts
            .ingest_snapshot(2, Some(0), Some(2), &[(1, 2, 0)], &[(1, 2)])
            .unwrap();
        // 回合 3：我方 3 号位新阵亡 ⇒ 增量只有这一条。
        facts
            .ingest_snapshot(3, Some(0), Some(4), &[], &[(1, 2), (0, 3)])
            .unwrap();
        assert_eq!(facts.turns()[0].deaths, vec![(Side::Enemy, 2)]);
        assert_eq!(facts.turns()[1].deaths, Vec::new(), "累计未变 ⇒ 无新阵亡");
        assert_eq!(facts.turns()[2].deaths, vec![(Side::My, 3)]);
        assert_eq!(facts.turns()[2].enemy_on_field, Some(4));
    }

    /// 被拒收的快照不得推进累计集合（否则下一回合的增量会漏记）。
    #[test]
    fn rejected_snapshot_does_not_advance_cumulative_state() {
        let mut facts = ReplayFacts::new("1", "windows", "");
        facts.ingest_snapshot(1, None, None, &[], &[(1, 2)]).unwrap();
        // 越界槽位 ⇒ 整条拒收。
        assert!(facts
            .ingest_snapshot(2, None, None, &[], &[(1, 2), (1, 9)])
            .is_err());
        // 下一回合仍在同一累计基线上做差 ⇒ 我方 0 号位阵亡仍被正确识别为「新增」。
        facts
            .ingest_snapshot(3, None, None, &[], &[(1, 2), (0, 0)])
            .unwrap();
        assert_eq!(facts.turns()[1].deaths, vec![(Side::My, 0)]);
    }

    /// 体积上限：200 回合 × 少量变化的实测 JSON 必须远低于服务端 64KB 闸。
    #[test]
    fn byte_budget_is_within_server_limit() {
        let mut facts = ReplayFacts::new("2598404597890420310", "windows", "2026-11-10T12:00:00Z");
        for turn in 1..=(MAX_TURNS as i32) {
            facts
                .ingest(TurnFact {
                    turn,
                    my_on_field: Some((turn % 6) as u8),
                    enemy_on_field: Some(((turn + 1) % 6) as u8),
                    hp: vec![
                        (Side::My, 0, 300 - turn),
                        (Side::Enemy, 2, 255 - turn),
                        (Side::My, 3, 180 - turn),
                    ],
                    hp_max: Vec::new(),
                    deaths: vec![(Side::Enemy, 2)],
                })
                .unwrap();
        }
        let bytes = facts.byte_len();
        assert!(bytes < MAX_BYTES, "实测 {bytes} 字节，超过 {MAX_BYTES}");
        // 往返后体积稳定（序列化确定性）。
        assert_eq!(ReplayFacts::from_json(&facts.to_json()).unwrap().byte_len(), bytes);
    }
}
