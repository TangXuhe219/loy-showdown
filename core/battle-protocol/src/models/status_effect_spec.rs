use serde::{Deserialize, Serialize};

/// 状态效果类型。
///
/// JSON 契约与 Dart `StatusTypeSpec` 对齐：poison/burn/freeze/parasite/stun/paralysis。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StatusTypeSpec {
    Poison,
    Burn,
    Freeze,
    Parasite,
    Stun,
    Paralysis,
}

/// 状态效果规格。
///
/// wire 契约对齐 Dart `StatusEffectSpec.toJson/fromJson`：
/// - 类型键名为 `'type'`（P0-4 修复：此前 serde 默认输出 `status_type`，
///   Dart 端按 `json['type']` 解析得 null 直接抛错，跨端收发 BattleState 必然失败）
/// - `stacks` 缺省 0（对齐 Dart fromJson `?? 0` 容错）
/// - `parasited_by` 为 null 时省略该键（对齐 Dart toJson 的 `if != null` 条件输出；
///   反序列化容许缺键，Dart 发来的 JSON 无此键也能解析）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusEffectSpec {
    #[serde(rename = "type")]
    pub status_type: StatusTypeSpec,
    #[serde(default)]
    pub stacks: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parasited_by: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// P0-4 回归：反序列化 Dart wire 格式（键名 'type'）。
    #[test]
    fn deserializes_dart_wire_format() {
        let json = serde_json::json!({"type": "poison", "stacks": 3});
        let spec: StatusEffectSpec = serde_json::from_value(json).expect("应解析 Dart 格式");
        assert!(matches!(spec.status_type, StatusTypeSpec::Poison));
        assert_eq!(spec.stacks, 3);
        assert!(spec.parasited_by.is_none(), "无 parasited_by 键应容许缺省");
    }

    /// P0-4 回归：序列化输出 Dart wire 键名 'type'（而非 'status_type'）。
    #[test]
    fn serializes_dart_wire_format() {
        let spec = StatusEffectSpec {
            status_type: StatusTypeSpec::Parasite,
            stacks: 2,
            parasited_by: Some("pet_1".to_string()),
        };
        let json = serde_json::to_value(&spec).unwrap();
        assert_eq!(json["type"], "parasite", "类型键名应为 'type'");
        assert!(json.get("status_type").is_none(), "不应输出 'status_type' 键");
        assert_eq!(json["stacks"], 2);
        assert_eq!(json["parasited_by"], "pet_1");
    }

    /// parasited_by 为 None 时省略该键（对齐 Dart toJson 条件输出），
    /// Dart 端 `json['parasited_by'] as String?` 解析 null/缺键均可。
    #[test]
    fn omits_null_parasited_by() {
        let spec = StatusEffectSpec {
            status_type: StatusTypeSpec::Burn,
            stacks: 1,
            parasited_by: None,
        };
        let json = serde_json::to_value(&spec).unwrap();
        assert!(json.get("parasited_by").is_none(), "null 时应省略 parasited_by 键");
    }

    /// stacks 缺省 0（对齐 Dart fromJson `?? 0`）。
    #[test]
    fn stacks_defaults_to_zero() {
        let json = serde_json::json!({"type": "stun"});
        let spec: StatusEffectSpec = serde_json::from_value(json).unwrap();
        assert_eq!(spec.stacks, 0);
    }

    /// round-trip：序列化→反序列化保持等价。
    #[test]
    fn round_trip() {
        let spec = StatusEffectSpec {
            status_type: StatusTypeSpec::Freeze,
            stacks: 5,
            parasited_by: None,
        };
        let json = serde_json::to_value(&spec).unwrap();
        let back: StatusEffectSpec = serde_json::from_value(json).unwrap();
        assert!(matches!(back.status_type, StatusTypeSpec::Freeze));
        assert_eq!(back.stacks, 5);
        assert!(back.parasited_by.is_none());
    }
}