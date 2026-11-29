use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::status_effect_spec::StatusTypeSpec;
use super::team_mark_spec::MarkTypeSpec;
use super::weather_spec::WeatherSpec;

/// 伤害结算事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DamageEvent {
    pub attacker_id: String,
    pub defender_id: String,
    pub skill_id: String,
    pub skill_name: String,
    pub damage: i32,
    pub defender_hp_after: i32,
    #[serde(default = "default_hit_count")]
    pub hit_count: i32,
    #[serde(default)]
    pub is_counter_success: bool,
    /// ADR-373（2026-11-20 新增）：被应对技能类别（`physical/magical/status/defense`）。
    ///
    /// 仅**应对成功方**的事件填充；被应对方/反击事件缺省。客户端据此编排
    /// 「被应对动作先出 → 30% 应对动作插入」；旧客户端忽略未知字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub countered_skill_category: Option<String>,
    /// ADR-334（2026-11-10 新增）：伤害推演（公式输入 + 分步 + 通道归因）。
    ///
    /// 形状 = `battle_core::models::damage_derivation::DamageDerivation` 的 JSON。
    /// 用 `Value` 而非强类型：本 crate 与 battle-core 解耦（协议层不感知引擎结构），
    /// 且对客户端是 **additive 可选字段**——旧客户端忽略未知字段，新客户端缺字段即
    /// 不显示明细入口（诚实降级，L1-019）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub derivation: Option<Value>,
}

fn default_hit_count() -> i32 {
    1
}

/// 精灵倒下事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FaintEvent {
    pub player_id: String,
    pub pet_id: String,
}

/// 精灵复活事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviveEvent {
    pub player_id: String,
    pub pet_id: String,
    pub hp_after: i32,
}

/// 换人事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwitchEvent {
    pub player_id: String,
    pub old_pet_id: String,
    pub new_pet_id: String,
}

/// 共鸣魔法触发事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResonanceEvent {
    pub player_id: String,
    /// 共鸣魔法类型（'willpowerEnhance' / 'evolutionPower'）。
    pub resonance_type: String,
}

/// 首领化事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeaderTransformEvent {
    pub player_id: String,
    pub pet_id: String,
}

/// 形态转化事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormTransformEvent {
    pub player_id: String,
    pub pet_id: String,
}

/// 状态效果附加事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusAppliedEvent {
    pub pet_id: String,
    pub status_type: StatusTypeSpec,
    pub stacks: i32,
}

/// 状态效果 tick 事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusTickEvent {
    pub pet_id: String,
    pub status_type: StatusTypeSpec,
    pub damage: i32,
}

/// 状态效果清除事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusClearedEvent {
    pub pet_id: String,
}

/// 天气变化事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WeatherChangedEvent {
    pub weather: WeatherSpec,
    pub turns: i32,
}

/// 队伍印记附加事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarkAppliedEvent {
    pub player_id: String,
    pub mark_type: MarkTypeSpec,
    pub stacks: i32,
}

/// 队伍印记消耗事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarkConsumedEvent {
    pub player_id: String,
    pub mark_type: MarkTypeSpec,
    pub stacks: i32,
}

/// 能力等级变化事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatStageChangedEvent {
    pub pet_id: String,
    pub stat_name: String,
    pub delta: i32,
}

/// 特性触发事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraitTriggeredEvent {
    pub pet_id: String,
    pub trait_name: String,
    pub effect_brief: String,
}

/// 骰子掷点事件（「游戏的本质」S5，ADR-303）：holder 入场掷骰生效。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiceRolledEvent {
    pub holder_side: usize,
    pub holder_pet_id: String,
    pub roll: i32,
    pub stage: u8,
}

/// 骰子效果清空事件（对手切人消散）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiceEffectsClearedEvent {
    pub switching_side: usize,
    pub cleared: usize,
}

/// 非攻击技能使用事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillUsedEvent {
    pub player_id: String,
    pub pet_id: String,
    pub skill_id: String,
    pub skill_name: String,
    pub category: String,
    #[serde(default)]
    pub is_counter_success: bool,
    /// ADR-373：被应对技能类别（仅应对成功方填充，缺省不产键）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub countered_skill_category: Option<String>,
}

/// 阶段开始标记事件数据。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhaseStartEventData {
    pub phase_code: String,
    pub phase_label: String,
}

/// 单个事件项（kind 区分类型）。
///
/// JSON 契约与 Dart `BattleEvent` 完全对齐：`{kind, payload, phase?}`。
/// - `kind` 为 17 种字符串之一（见 [BattleEvent::KINDS]）
/// - `payload` 为任意 JSON 对象（各 kind 对应的事件 struct 序列化结果）
/// - `phase` 为事件所属阶段编号（如 '2.1'），旧版兼容可空
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BattleEvent {
    pub kind: String,
    pub payload: Value,
    pub phase: Option<String>,
}

impl BattleEvent {
    /// 全部事件 kind 取值（与 Dart battle_protocol 对齐）。
    pub const KINDS: &'static [&'static str] = &[
        "phase_start",
        "damage",
        "faint",
        "revive",
        "switch",
        "resonance",
        "leader_transform",
        "form_transform",
        "status_applied",
        "status_tick",
        "status_cleared",
        "weather_changed",
        "mark_applied",
        "mark_consumed",
        "stat_stage_changed",
        "trait_triggered",
        "skill_used",
        // 骰子事件（「游戏的本质」S5，ADR-303）
        "dice_rolled",
        "dice_effects_cleared",
    ];

    /// 从 kind + 具体事件结构构造（payload 序列化为 JSON 对象）。
    pub fn new<K: ToString>(kind: K, payload: impl Serialize, phase: Option<String>) -> Self {
        Self {
            kind: kind.to_string(),
            payload: serde_json::to_value(payload).unwrap_or(Value::Null),
            phase,
        }
    }

    pub fn as_phase_start(&self) -> Option<PhaseStartEventData> {
        (self.kind == "phase_start")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_damage(&self) -> Option<DamageEvent> {
        (self.kind == "damage")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_faint(&self) -> Option<FaintEvent> {
        (self.kind == "faint")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_revive(&self) -> Option<ReviveEvent> {
        (self.kind == "revive")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_switch(&self) -> Option<SwitchEvent> {
        (self.kind == "switch")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_resonance(&self) -> Option<ResonanceEvent> {
        (self.kind == "resonance")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_leader_transform(&self) -> Option<LeaderTransformEvent> {
        (self.kind == "leader_transform")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_form_transform(&self) -> Option<FormTransformEvent> {
        (self.kind == "form_transform")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_status_applied(&self) -> Option<StatusAppliedEvent> {
        (self.kind == "status_applied")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_status_tick(&self) -> Option<StatusTickEvent> {
        (self.kind == "status_tick")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_status_cleared(&self) -> Option<StatusClearedEvent> {
        (self.kind == "status_cleared")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_weather_changed(&self) -> Option<WeatherChangedEvent> {
        (self.kind == "weather_changed")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_mark_applied(&self) -> Option<MarkAppliedEvent> {
        (self.kind == "mark_applied")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_mark_consumed(&self) -> Option<MarkConsumedEvent> {
        (self.kind == "mark_consumed")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_stat_stage_changed(&self) -> Option<StatStageChangedEvent> {
        (self.kind == "stat_stage_changed")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_trait_triggered(&self) -> Option<TraitTriggeredEvent> {
        (self.kind == "trait_triggered")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_skill_used(&self) -> Option<SkillUsedEvent> {
        (self.kind == "skill_used")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_dice_rolled(&self) -> Option<DiceRolledEvent> {
        (self.kind == "dice_rolled")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }

    pub fn as_dice_effects_cleared(&self) -> Option<DiceEffectsClearedEvent> {
        (self.kind == "dice_effects_cleared")
            .then(|| serde_json::from_value(self.payload.clone()).ok())
            .flatten()
    }
}
