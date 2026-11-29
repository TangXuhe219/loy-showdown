//! ADR-170 P0 · 伤害观测与上下文契约（`damage_observation/v1`）。
//!
//! 本模块**只定义数据契约**，不做反解/枚举；P1 起由 `damage_reverse` 的同源原语消费。
//! 口径（ADR-170 §四）：
//! - 观测 = 单段结算伤害（连击/多段由采集侧折算；未折算 ⇒ `context.incomplete=true`）；
//! - 上下文在伤害时刻冻结（能力等级/效果/天气/印记），事后状态不得回填；
//! - `context.incomplete=true` 的观测禁止判矛盾（只记 inconclusive）。
//!
//! JSON Schema：`docs/data/damage_observation_v1.schema.json`（字段名 snake_case 对齐）。

use serde::{Deserialize, Serialize};

pub const DAMAGE_OBSERVATION_SCHEMA: &str = "damage_observation/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    My,
    Enemy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillCategory {
    Physical,
    Magical,
    Defense,
    Status,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceTier {
    Protocol,
    Vision,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EffectPolarity {
    Positive,
    Negative,
    Neutral,
    Permanent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Combatant {
    pub side: Side,
    pub entity_id: Option<u64>,
    pub cluster_id: Option<u64>,
    pub slot: Option<u32>,
    pub name: String,
    pub form: Option<String>,
    pub form_conf: Option<u64>,
    pub level: Option<u32>,
    /// 我方=true（配置已知）；敌方=false（由 solver 枚举候选）。
    pub config_known: bool,
    pub config_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillInfo {
    pub id: i64,
    pub name: String,
    pub category: SkillCategory,
    pub power: i32,
    pub r#type: String,
    pub hits: u32,
    pub counter_type: Option<String>,
    pub is_combo: bool,
    pub is_charge_skill: bool,
    pub is_swift: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StatStages {
    pub attack: i32,
    pub defense: i32,
    pub magic_attack: i32,
    pub magic_defense: i32,
    pub speed: i32,
    pub accuracy: i32,
    pub evasion: i32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StatStagesPair {
    pub attacker: StatStages,
    pub defender: StatStages,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StatsKnown {
    pub hp: Option<i32>,
    pub attack: Option<i32>,
    pub defense: Option<i32>,
    pub magic_attack: Option<i32>,
    pub magic_defense: Option<i32>,
    pub speed: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EffectSnapshot {
    pub id: i64,
    pub name: Option<String>,
    pub stacks: i32,
    pub polarity: EffectPolarity,
    pub damage_relevant: Option<bool>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EffectsSnapshot {
    pub attacker: Vec<EffectSnapshot>,
    pub defender: Vec<EffectSnapshot>,
    pub field: Vec<EffectSnapshot>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MarksSnapshot {
    pub my: Vec<serde_json::Value>,
    pub enemy: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TraitsKnown {
    pub attacker: Option<String>,
    pub defender: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TraitsUnknown {
    pub attacker: bool,
    pub defender: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContextSnapshot {
    pub attacker_stats: StatsKnown,
    pub defender_stats: StatsKnown,
    pub stat_stages: StatStagesPair,
    pub effects: EffectsSnapshot,
    pub weather: Option<String>,
    pub terrain: Option<String>,
    pub marks: MarksSnapshot,
    pub traits_known: TraitsKnown,
    #[serde(default)]
    pub traits_unknown: TraitsUnknown,
    pub incomplete: bool,
    pub gaps: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DamageObservationV1 {
    pub schema: String,
    pub battle_id: Option<String>,
    pub ledger_id: Option<String>,
    pub turn: u32,
    pub seq: u32,
    pub t: Option<String>,
    pub attacker: Combatant,
    pub defender: Combatant,
    pub skill: SkillInfo,
    pub damage_per_hit: i32,
    pub hits: u32,
    pub total_damage: i32,
    pub hp_before: Option<i32>,
    pub hp_after: Option<i32>,
    pub hp_max: Option<i32>,
    pub overflow: Option<i32>,
    pub is_killing_blow: Option<bool>,
    pub context: ContextSnapshot,
    pub evidence_tier: EvidenceTier,
    pub source: Option<String>,
    pub parser_rev: String,
    pub engine_rev: String,
    pub data_rev: Option<String>,
    pub note: Option<String>,
}

impl DamageObservationV1 {
    /// 上下文是否完整（不完备的观测只能判 inconclusive，禁止 contradiction / 候选枚举）。
    pub fn context_complete(&self) -> bool {
        !self.context.incomplete && self.context.gaps.is_empty()
    }

    /// 单段伤害×段数是否与 total 自洽（不一致 ⇒ 采集折算错误，先修采集）。
    pub fn damage_consistent(&self) -> bool {
        self.total_damage == self.damage_per_hit.saturating_mul(self.hits as i32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
      "schema":"damage_observation/v1",
      "battle_id":"18118577236222415",
      "ledger_id":"ledger_x",
      "turn":3,
      "seq":7,
      "t":"2026-10-20T08:40:31Z",
      "attacker":{"side":"my","entity_id":5118,"cluster_id":4,"slot":3,"name":"乌拉塔",
        "form":null,"form_conf":410536,"level":100,"config_known":true,"config_ref":"team:main"},
      "defender":{"side":"enemy","entity_id":61506,"cluster_id":406,"slot":5,"name":"帅帅魔偶",
        "form":null,"form_conf":3001001,"level":100,"config_known":false,"config_ref":null},
      "skill":{"id":7090271,"name":"滚雪球","category":"physical","power":100,"type":"ice",
        "hits":1,"counter_type":"none","is_combo":false,"is_charge_skill":false,"is_swift":false},
      "damage_per_hit":265,
      "hits":1,
      "total_damage":265,
      "hp_before":265,
      "hp_after":0,
      "hp_max":405,
      "overflow":62,
      "is_killing_blow":true,
      "context":{
        "attacker_stats":{"hp":493,"attack":300,"defense":200,"magic_attack":100,
          "magic_defense":100,"speed":220},
        "defender_stats":{"hp":null,"attack":null,"defense":null,"magic_attack":null,
          "magic_defense":null,"speed":null},
        "stat_stages":{"attacker":{"attack":0,"defense":0,"magic_attack":0,"magic_defense":0,
          "speed":0,"accuracy":0,"evasion":0},
          "defender":{"attack":0,"defense":0,"magic_attack":0,"magic_defense":0,
          "speed":0,"accuracy":0,"evasion":0}},
        "effects":{"attacker":[],"defender":[],"field":[]},
        "weather":null,"terrain":null,"marks":{"my":[],"enemy":[]},
        "traits_known":{"attacker":null,"defender":null},
        "traits_unknown":{"attacker":false,"defender":true},
        "incomplete":false,"gaps":[]
      },
      "evidence_tier":"protocol",
      "source":"ledger/raw_0009",
      "parser_rev":"protocol-wire@0.1.0",
      "engine_rev":"core@0.1.0",
      "data_rev":"seed_db@app-1.0.18",
      "note":null
    }"#;

    #[test]
    fn deserializes_contract_and_checks_consistency() {
        let obs: DamageObservationV1 = serde_json::from_str(SAMPLE).unwrap();
        assert_eq!(obs.schema, DAMAGE_OBSERVATION_SCHEMA);
        assert_eq!(obs.attacker.side, Side::My);
        assert_eq!(obs.defender.side, Side::Enemy);
        assert_eq!(obs.skill.category, SkillCategory::Physical);
        assert_eq!(obs.evidence_tier, EvidenceTier::Protocol);
        assert!(obs.context_complete());
        assert!(obs.damage_consistent());
    }

    #[test]
    fn incomplete_context_is_not_contradiction_ready() {
        let mut obs: DamageObservationV1 = serde_json::from_str(SAMPLE).unwrap();
        obs.context.incomplete = true;
        obs.context.gaps.push("effect_unmapped".to_string());
        assert!(!obs.context_complete());
        obs.total_damage = 1;
        assert!(!obs.damage_consistent());
    }
}
