//! 效果分派器（对齐 Dart scripted_trait/effect_executor.dart，12 种效果）。
//!
//! 每个 trigger 的 effect 由对应查询型 hook 分派：条件满足 → 按效果类型计算贡献值。
//! 数值参数容错：接受 int / double / 数字字符串，统一转数值（对齐 Dart 语义）。

use std::collections::HashMap;

use serde_json::Value as Json;

use super::schema::EffectConfig;

/// 效果计算结果（按 hook 的返回类型分发）。
#[derive(Debug, Clone, PartialEq)]
pub enum EffectOutcome {
    /// 乘区/增量（f64）。
    Float(f64),
    /// 固定值/层数（i32）。
    Int(i32),
    /// 布尔（免疫/允许类）。
    Bool(bool),
}

/// 从 params 读取数值（int / float / 数字字符串；缺失或非法返回默认值）。
fn param_num(params: &HashMap<String, Json>, key: &str, default: f64) -> f64 {
    params
        .get(key)
        .and_then(|v| match v {
            Json::Number(n) => n.as_f64(),
            Json::String(s) => s.parse::<f64>().ok(),
            _ => None,
        })
        .unwrap_or(default)
}

/// 从 params 读取整数（round 截断）。
fn param_int(params: &HashMap<String, Json>, key: &str, default: i32) -> i32 {
    param_num(params, key, default as f64) as i32
}

/// 执行效果：按 type 分派（仅返回数值/布尔；provide_stat_bonus 的 stat 匹配
/// 与 override 类的"首个匹配生效"由 ScriptedTrait 的 hook 层处理）。
pub fn execute(effect: &EffectConfig) -> Result<EffectOutcome, String> {
    let params = &effect.params;
    let outcome = match effect.r#type.as_str() {
        // ── 乘区（f64） ──
        "modify_incoming_damage" => {
            EffectOutcome::Float(param_num(params, "modifier", 1.0))
        }
        "modify_energy_cost_multiplier" => {
            EffectOutcome::Float(param_num(params, "multiplier", 1.0))
        }
        "override_type_modifier" => {
            EffectOutcome::Float(param_num(params, "modifier", 0.0))
        }
        // ── 增量（f64） ──
        "modify_skill_power_multiplier" => {
            EffectOutcome::Float(param_num(params, "delta", 0.0))
        }
        "modify_skill_power_percent" => {
            EffectOutcome::Float(param_num(params, "delta", 0.0))
        }
        "provide_stat_bonus" => EffectOutcome::Float(param_num(params, "bonus", 0.0)),
        // ── 增量（i32） ──
        "modify_skill_power_fixed" => {
            EffectOutcome::Int(param_int(params, "delta", 0))
        }
        "modify_priority" => EffectOutcome::Int(param_int(params, "delta", 0)),
        "modify_hit_count" => EffectOutcome::Int(param_int(params, "delta", 0)),
        "override_hit_count" => EffectOutcome::Int(param_int(params, "count", 0)),
        // ── 布尔 ──
        "allow_charging_any_skill" => EffectOutcome::Bool(true),
        "immune_fatal_damage" => EffectOutcome::Bool(true),
        other => return Err(format!("未知效果类型: {other}")),
    };
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn effect(json: serde_json::Value) -> EffectConfig {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn incoming_damage_multiplier() {
        let e = effect(json!({"type": "modify_incoming_damage", "params": {"modifier": 0.7}}));
        assert_eq!(execute(&e).unwrap(), EffectOutcome::Float(0.7));
    }

    #[test]
    fn numeric_string_param() {
        // 数值参数接受字符串（对齐 Dart 容错）。
        let e = effect(json!({"type": "modify_skill_power_fixed", "params": {"delta": "40"}}));
        assert_eq!(execute(&e).unwrap(), EffectOutcome::Int(40));
    }

    #[test]
    fn default_params() {
        let e = effect(json!({"type": "modify_incoming_damage", "params": {}}));
        assert_eq!(execute(&e).unwrap(), EffectOutcome::Float(1.0));
        let e = effect(json!({"type": "immune_fatal_damage", "params": {}}));
        assert_eq!(execute(&e).unwrap(), EffectOutcome::Bool(true));
    }
}
