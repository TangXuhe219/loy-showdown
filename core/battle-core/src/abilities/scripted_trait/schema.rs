//! 脚本特性 schema（对齐 Dart scripted_trait/traits_schema.dart）。
//!
//! traits.json 数据模型 + 事件-效果兼容矩阵校验。
//! 结构：`{schema_version, traits:[{name, description, is_permanent, initial_energy,
//! energy_cap, triggers:[{event, condition, effect:{type, params}}]}]}`。

use serde::Deserialize;
use std::collections::HashMap;

/// traits.json 根配置。
#[derive(Debug, Clone, Deserialize)]
pub struct TraitsConfig {
    pub schema_version: Option<String>,
    #[serde(default)]
    pub traits: Vec<TraitConfig>,
}

/// 单个特性声明。
#[derive(Debug, Clone, Deserialize)]
pub struct TraitConfig {
    /// 特性名（与 pet_forms.trait_name 一致，包内唯一）。
    pub name: String,
    /// 仅展示。
    pub description: Option<String>,
    /// 增益是否永久（换人不消失）。
    #[serde(default)]
    pub is_permanent: bool,
    /// 初始能量。
    #[serde(default = "default_energy")]
    pub initial_energy: i32,
    /// 能量上限。
    #[serde(default = "default_energy")]
    pub energy_cap: i32,
    #[serde(default)]
    pub triggers: Vec<TriggerConfig>,
}

fn default_energy() -> i32 {
    10
}

/// 触发配置。
#[derive(Debug, Clone, Deserialize)]
pub struct TriggerConfig {
    /// 事件名（on_incoming_damage / on_skill_power / ...）。
    pub event: String,
    /// 条件表达式（空串 = 恒真）。
    #[serde(default)]
    pub condition: String,
    pub effect: EffectConfig,
}

/// 效果配置。
#[derive(Debug, Clone, Deserialize)]
pub struct EffectConfig {
    /// 效果类型（见 [VALID_EFFECTS_FOR_EVENT]）。
    pub r#type: String,
    #[serde(default)]
    pub params: HashMap<String, serde_json::Value>,
}

/// 事件 → 允许的效果类型（对齐 Dart eventEffectTypes 兼容矩阵）。
pub const EFFECTS_FOR_EVENT: &[(&str, &[&str])] = &[
    ("on_incoming_damage", &["modify_incoming_damage"]),
    (
        "on_skill_power",
        &[
            "modify_skill_power_multiplier",
            "modify_skill_power_percent",
            "modify_skill_power_fixed",
        ],
    ),
    ("on_stat_query", &["provide_stat_bonus"]),
    ("on_type_modifier", &["override_type_modifier"]),
    ("on_priority", &["modify_priority"]),
    ("on_hit_count", &["modify_hit_count", "override_hit_count"]),
    ("on_self_energy_cost", &["modify_energy_cost_multiplier"]),
    ("on_charging_query", &["allow_charging_any_skill"]),
    ("on_fatal_damage", &["immune_fatal_damage"]),
];

/// 校验事件-效果兼容性；不兼容返回 false。
pub fn is_effect_valid_for_event(event: &str, effect_type: &str) -> bool {
    EFFECTS_FOR_EVENT
        .iter()
        .find(|(e, _)| *e == event)
        .map(|(_, types)| types.contains(&effect_type))
        .unwrap_or(false)
}

impl TraitsConfig {
    /// 解析 traits.json；事件-效果不兼容的 trigger 丢弃并计入 dropped。
    pub fn from_json(json: &str) -> Result<Self, String> {
        let mut config: TraitsConfig = serde_json::from_str(json)
            .map_err(|e| format!("traits.json 解析失败: {e}"))?;
        let mut dropped = 0usize;
        for trait_cfg in &mut config.traits {
            trait_cfg.triggers.retain(|t| {
                if is_effect_valid_for_event(&t.event, &t.effect.r#type) {
                    true
                } else {
                    dropped += 1;
                    false
                }
            });
        }
        if dropped > 0 {
            // battle-core 无 tracing 依赖，用 eprintln 输出启动期告警。
            eprintln!("[scripted_trait] 丢弃 {dropped} 个事件-效果不兼容的 trigger");
        }
        Ok(config)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_valid_config() {
        let json = r#"{
          "schema_version": "1.0",
          "traits": [
            {"name": "硬甲", "triggers": [
              {"event": "on_incoming_damage", "effect": {"type": "modify_incoming_damage", "params": {"modifier": 0.5}}}
            ]},
            {"name": "顺风", "triggers": [
              {"event": "on_skill_power", "effect": {"type": "modify_skill_power_multiplier", "params": {"delta": 0.5}}}
            ]}
          ]
        }"#;
        let config = TraitsConfig::from_json(json).unwrap();
        assert_eq!(config.traits.len(), 2);
        assert!(config.traits[0].triggers[0].condition.is_empty());
        assert!(!config.traits[0].is_permanent);
        assert_eq!(config.traits[0].initial_energy, 10);
    }

    #[test]
    fn drop_incompatible_trigger() {
        // on_incoming_damage 不允许 override_type_modifier → 该 trigger 被丢弃。
        let json = r#"{"traits": [{"name": "X", "triggers": [
          {"event": "on_incoming_damage", "effect": {"type": "override_type_modifier", "params": {}}}
        ]}]}"#;
        let config = TraitsConfig::from_json(json).unwrap();
        assert!(config.traits[0].triggers.is_empty());
    }
}
