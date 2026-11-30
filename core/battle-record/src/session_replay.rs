//! 对局回放包（`battle_session_replay/v1`）——**ADR-434 批 A / 全仓唯一逐回合战斗上下文契约**。
//!
//! 本模块是**纯契约层**（与 `battle-record` 的定位一致：零内部依赖、无 IO、无全局状态），
//! 供 Windows / Android / Web / 服务端共同消费。
//!
//! ## 与既有结构的边界
//!
//! - `protocol_wire::battle_replay`（`battle_replay/v1`）：**原始帧**，上游证据，本包不内嵌；
//! - `battle_core::replay_facts`（`replay_facts/v1`）：展示/上传用的观测契约（≤64KB），
//!   只有回合/在场/HP/阵亡；其 turns 是本包 `observed` 的**严格子集**（D11-6 语义冻结）；
//! - 本模块：面向**引擎重放**的包——静态种子（含来源）、逐回合动作（输入）、逐回合观测
//!   （对照）、以及 `comparable`（本回合差异是否可归因）。**不驱动引擎、不派生伤害**。
//!
//! 引擎驱动器单点在 `battle-core`（D11-3），本 crate 不依赖它（保持零内部依赖）。
//!
//! ## 设计纪律（L1-019）
//!
//! - **输入与观测分开**：`actions` 是喂给引擎的输入；`observed` 是对拍用的协议真值。
//!   把观测回喂引擎就是循环论证，字段层面就禁止混用；
//! - **未知就是未知**：种子字段用 `Option` + `Provenance`，不用默认值冒充；
//! - `comparable.ok` 只在「输入完整 + 测量完整 + 观测完整」三者同时成立时为 true；
//!   任何近似都必须进 `reasons`，不允许让近似值静默流入结论。
//!
//! 本模块是纯数据契约，无 IO、无全局状态（L1-003 / L2-004）。

use serde::{Deserialize, Serialize};

use crate::types::FactSource;

/// schema 标识（改语义必须升版本）。
pub const SCHEMA: &str = "battle_session_replay/v1";

/// 字段来源。`Protocol` = 协议直接下发；`Observed` = 由协议动作/表现观测归纳；
/// `Inferred` = 推断；`Fallback` = 兜底；`Absent` = 缺省/未提供。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provenance {
    Protocol,
    Observed,
    Inferred,
    Fallback,
    Absent,
}

impl Provenance {
    /// 映射到既有 [`FactSource`]（D11-5：**不扩变体**，避免旧端 serde 遇到未知变体失败）。
    ///
    /// `protocol | observed → Protocol`；`inferred → Engine`；`fallback | absent → Unknown`。
    /// 技能面分类仍由既有 `SkillFaceSource` 承担，不由本枚举派生。
    pub fn to_fact_source(self) -> FactSource {
        match self {
            Provenance::Protocol | Provenance::Observed => FactSource::Protocol,
            Provenance::Inferred => FactSource::Engine,
            Provenance::Fallback | Provenance::Absent => FactSource::Unknown,
        }
    }
}

/// 克制表来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TypeChart {
    /// 无平台注入，按中性 1.0 计算（漂移源，必须登记）。
    Neutral,
    /// 表驱动/平台注入。
    Table,
}

/// 能量初值来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EnergyInit {
    /// 固定 10/10（协议初值不在本层）。
    Default10,
    /// 协议给初值。
    Protocol,
}

/// 一局回放包的元信息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub battle_id: String,
    pub source: String,
    #[serde(default)]
    pub fidelity: Option<String>,
    #[serde(default)]
    pub captured_at: Option<String>,
}

/// 本包在测量上的近似（全局生效，逐回合 `comparable.reasons` 会重复引用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measurement {
    pub stats_injected: bool,
    pub type_chart: TypeChart,
    pub energy_init: EnergyInit,
    #[serde(default)]
    pub registered_approximations: Vec<String>,
}

/// 六维（与 `PetStatsSpec` 同序；本模块不依赖引擎模型，保持数据契约独立）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats6 {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 技能引用（id 可能缺失：兜底聚能没有协议 id）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSeed {
    pub id: Option<u64>,
    pub name: Option<String>,
}

/// 单侧静态种子（一局开始时的阵容；不是某回合的实时状态）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSeed {
    pub slot: u8,
    #[serde(default)]
    pub name: Option<String>,
    /// 特性名（协议不给；由 confId → `form_traits` 生成表解析，缺失 = 未知）。
    #[serde(default)]
    pub trait_name: Option<String>,
    #[serde(default)]
    pub trait_uid: Option<String>,
    #[serde(default)]
    pub level: Option<i32>,
    #[serde(default)]
    pub max_hp: Option<i32>,
    #[serde(default)]
    pub skills: Vec<SkillSeed>,
    #[serde(default)]
    pub stats: Option<Stats6>,
    pub stats_provenance: Provenance,
    pub skills_provenance: Provenance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideSeed {
    #[serde(default)]
    pub pets: Vec<PetSeed>,
}

/// 动作种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    Cast,
    Switch,
}

/// 本回合喂给引擎的动作（v1：每侧至多一条；`source` 说明是观测还是兜底）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionRecord {
    pub kind: ActionKind,
    /// 施放者槽位（0..=5；None = 协议未给或换人动作）。
    #[serde(default)]
    pub actor_slot: Option<u8>,
    /// 施放技能 id（`kind = cast`；兜底聚能可能没有协议 id）。
    #[serde(default)]
    pub skill_id: Option<u64>,
    #[serde(default)]
    pub skill_name: Option<String>,
    /// 换人目标槽（`kind = switch`）。
    #[serde(default)]
    pub to_slot: Option<u8>,
    pub source: Provenance,
}

/// HP 观测（当前绝对值；不是伤害增量）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HpObs {
    pub side: u8,
    pub slot: u8,
    pub hp: i32,
}

/// 槽位引用（阵亡等）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotRef {
    pub side: u8,
    pub slot: u8,
}

/// 本回合的协议观测（对照真值，不是输入）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnObserved {
    #[serde(default)]
    pub my_on_field: Option<u8>,
    #[serde(default)]
    pub enemy_on_field: Option<u8>,
    #[serde(default)]
    pub hp: Vec<HpObs>,
    /// 本回合新增阵亡（增量；累计由消费方按回合折叠）。
    #[serde(default)]
    pub deaths: Vec<SlotRef>,
}

/// 可归因性：三者同时成立才允许把本回合差异当「引擎问题」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparable {
    pub ok: bool,
    pub input_complete: bool,
    pub measurement_complete: bool,
    pub observations_complete: bool,
    #[serde(default)]
    pub reasons: Vec<String>,
}

impl Comparable {
    /// `ok` 由三项自动推导（不手填，防自相矛盾）。
    pub fn new(
        input_complete: bool,
        measurement_complete: bool,
        observations_complete: bool,
        reasons: Vec<String>,
    ) -> Self {
        Self {
            ok: input_complete && measurement_complete && observations_complete,
            input_complete,
            measurement_complete,
            observations_complete,
            reasons,
        }
    }
}

/// 单回合：输入动作 + 协议观测 + 可归因性。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    pub turn: i32,
    /// 下标 0 = 我方，1 = 敌方；`null` = 本回合未给动作。
    pub actions: [Option<ActionRecord>; 2],
    pub observed: TurnObserved,
    pub comparable: Comparable,
}

/// 局初状态（bundle 没有独立字段时，驱动器只能拿首回合观测凑——会差一个换人）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Initial {
    #[serde(default)]
    pub my_on_field: Option<u8>,
    #[serde(default)]
    pub enemy_on_field: Option<u8>,
}

/// 一局回放包。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionReplay {
    pub schema: String,
    pub meta: Meta,
    #[serde(default)]
    pub notes: Vec<String>,
    /// 局初在场位（协议首帧锚；缺失 = 未知，驱动器回退首回合观测）。
    #[serde(default)]
    pub initial: Initial,
    pub measurement: Measurement,
    /// 下标 0 = 我方，1 = 敌方。
    pub sides: [SideSeed; 2],
    pub turns: Vec<TurnRecord>,
}

impl SessionReplay {
    pub fn new(meta: Meta, measurement: Measurement, sides: [SideSeed; 2]) -> Self {
        Self {
            schema: SCHEMA.to_string(),
            meta,
            notes: Vec::new(),
            initial: Initial::default(),
            measurement,
            sides,
            turns: Vec::new(),
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("SessionReplay 序列化不应失败")
    }

    /// 反序列化 + 严格校验（消费端不猜）。
    pub fn from_json(raw: &str) -> Result<Self, String> {
        let replay: Self = serde_json::from_str(raw).map_err(|error| format!("非法 JSON: {error}"))?;
        replay.validate()?;
        Ok(replay)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.schema != SCHEMA {
            return Err(format!("schema 不匹配: {}", self.schema));
        }
        if self.meta.battle_id.trim().is_empty() {
            return Err("battleId 为空".into());
        }
        for (side, seed) in self.sides.iter().enumerate() {
            if seed.pets.len() > 6 {
                return Err(format!("side{side} 槽数超限: {}", seed.pets.len()));
            }
            let mut slots = [false; 6];
            for pet in &seed.pets {
                if pet.slot > 5 {
                    return Err(format!("side{side} 槽位越界: {}", pet.slot));
                }
                if slots[pet.slot as usize] {
                    return Err(format!("side{side} 槽位重复: {}", pet.slot));
                }
                slots[pet.slot as usize] = true;
            }
        }
        for (label, slot) in [
            ("initial.myOnField", self.initial.my_on_field),
            ("initial.enemyOnField", self.initial.enemy_on_field),
        ] {
            if slot.map(|slot| slot > 5).unwrap_or(false) {
                return Err(format!("{label} 越界: {slot:?}"));
            }
        }
        let mut previous = 0i32;
        for turn in &self.turns {
            if turn.turn <= 0 || turn.turn <= previous {
                return Err(format!("回合号非递增: {previous} -> {}", turn.turn));
            }
            previous = turn.turn;
            for action in turn.actions.iter().flatten() {
                if let Some(slot) = action.actor_slot {
                    if slot > 5 {
                        return Err(format!("T{} 施放者槽位越界: {slot}", turn.turn));
                    }
                }
                if let Some(slot) = action.to_slot {
                    if slot > 5 {
                        return Err(format!("T{} 换人槽位越界: {slot}", turn.turn));
                    }
                }
                match action.kind {
                    ActionKind::Cast if action.to_slot.is_some() => {
                        return Err(format!("T{} cast 不应带 toSlot", turn.turn));
                    }
                    ActionKind::Switch
                        if action.to_slot.is_none()
                            || action.skill_id.is_some()
                            || action.skill_name.is_some() =>
                    {
                        return Err(format!("T{} switch 字段不一致", turn.turn));
                    }
                    _ => {}
                }
            }
            for hp in &turn.observed.hp {
                if hp.side > 1 || hp.slot > 5 {
                    return Err(format!("T{} HP 越界: {}:{}", turn.turn, hp.side, hp.slot));
                }
            }
            for death in &turn.observed.deaths {
                if death.side > 1 || death.slot > 5 {
                    return Err(format!("T{} 阵亡越界: {}:{}", turn.turn, death.side, death.slot));
                }
            }
            if let Some(slot) = turn.observed.my_on_field {
                if slot > 5 {
                    return Err(format!("T{} 我方在场越界: {slot}", turn.turn));
                }
            }
            if let Some(slot) = turn.observed.enemy_on_field {
                if slot > 5 {
                    return Err(format!("T{} 敌方在场越界: {slot}", turn.turn));
                }
            }
            let expected = turn.comparable.input_complete
                && turn.comparable.measurement_complete
                && turn.comparable.observations_complete;
            if turn.comparable.ok != expected {
                return Err(format!("T{} comparable.ok 与三项不一致", turn.turn));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> SessionReplay {
        let pet = PetSeed {
            slot: 0,
            name: Some("迪莫".into()),
            level: Some(60),
            max_hp: Some(374),
            skills: vec![SkillSeed {
                id: Some(7000030),
                name: Some("聚能".into()),
            }],
            stats: None,
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Protocol,
        };
        let measurement = Measurement {
            stats_injected: false,
            type_chart: TypeChart::Neutral,
            energy_init: EnergyInit::Default10,
            registered_approximations: vec!["stats_not_injected".into()],
        };
        let mut replay = SessionReplay::new(
            Meta {
                battle_id: "123".into(),
                source: "real_match".into(),
                fidelity: Some("A".into()),
                captured_at: None,
            },
            measurement,
            [SideSeed { pets: vec![pet] }, SideSeed { pets: Vec::new() }],
        );
        replay.turns.push(TurnRecord {
            turn: 1,
            actions: [
                Some(ActionRecord {
                    kind: ActionKind::Cast,
                    skill_id: Some(7000030),
                    skill_name: Some("聚能".into()),
                    to_slot: None,
                    source: Provenance::Observed,
                }),
                None,
            ],
            observed: TurnObserved {
                my_on_field: Some(0),
                enemy_on_field: None,
                hp: vec![HpObs { side: 0, slot: 0, hp: 300 }],
                deaths: Vec::new(),
            },
            comparable: Comparable::new(
                true,
                false,
                true,
                vec!["stats_not_injected".into()],
            ),
        });
        replay
    }

    #[test]
    fn roundtrip_and_schema() {
        let replay = sample();
        let json = replay.to_json();
        assert!(json.contains("\"schema\":\"battle_session_replay/v1\""));
        assert!(json.contains("\"statsProvenance\":\"absent\""));
        let parsed = SessionReplay::from_json(&json).unwrap();
        assert_eq!(parsed, replay);
    }

    #[test]
    fn validate_rejects_bad_slot_and_turn() {
        let mut replay = sample();
        replay.turns[0].observed.hp[0].slot = 6;
        assert!(replay.validate().is_err());
        let mut replay = sample();
        replay.turns.push(replay.turns[0].clone()); // 同回合重复
        assert!(replay.validate().is_err());
        let mut replay = sample();
        replay.turns[0].actions[0].as_mut().unwrap().to_slot = Some(1);
        assert!(replay.validate().is_err());
    }

    #[test]
    fn comparable_ok_requires_three_flags() {
        assert!(!Comparable::new(true, false, true, Vec::new()).ok);
        assert!(!Comparable::new(true, true, false, Vec::new()).ok);
        assert!(Comparable::new(true, true, true, Vec::new()).ok);
    }

    /// D11-5：来源映射单点，不扩 `FactSource` 变体。
    #[test]
    fn provenance_maps_to_fact_source() {
        for (provenance, expected) in [
            (Provenance::Protocol, FactSource::Protocol),
            (Provenance::Observed, FactSource::Protocol),
            (Provenance::Inferred, FactSource::Engine),
            (Provenance::Fallback, FactSource::Unknown),
            (Provenance::Absent, FactSource::Unknown),
        ] {
            assert_eq!(provenance.to_fact_source(), expected);
        }
    }
}
