use serde::{Deserialize, Serialize};

/// 印记类别。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarkCategorySpec {
    Positive,
    Negative,
}

/// 印记类型。
///
/// JSON 契约与 Dart `MarkTypeSpec` 对齐（snake_case，如 `electric_induction` / `dark_surge`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarkTypeSpec {
    Wet,
    Dragon,
    Charge,
    Wind,
    Electric,
    Photo,
    Attack,
    Sprout,
    Slow,
    Spirit,
    Meteor,
    Poison,
    Thorn,
    ElectricInduction,
    DarkSurge,
}

/// 队伍印记规格。
///
/// wire 契约对齐 Dart `TeamMarkSpec.toJson/fromJson`：
/// - 类型键名为 `'type'`（P0-5 修复：此前 serde 默认输出 `mark_type`，
///   Dart 端按 `json['type']` 解析直接抛 FormatException，
///   影响 `SideRuntime.pos_mark/neg_mark` 跨端互解析）
/// - `stacks` 缺省 1（对齐 Dart fromJson `?? 1` 容错）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamMarkSpec {
    #[serde(rename = "type")]
    pub mark_type: MarkTypeSpec,
    #[serde(default = "default_stacks")]
    pub stacks: i32,
}

fn default_stacks() -> i32 {
    1
}

#[cfg(test)]
mod tests {
    use super::*;

    /// P0-5 回归：反序列化 Dart wire 格式（键名 'type'，含 snake_case 印记类型）。
    #[test]
    fn deserializes_dart_wire_format() {
        let json = serde_json::json!({"type": "meteor", "stacks": 2});
        let spec: TeamMarkSpec = serde_json::from_value(json).expect("应解析 Dart 格式");
        assert!(matches!(spec.mark_type, MarkTypeSpec::Meteor));
        assert_eq!(spec.stacks, 2);
    }

    /// P0-5 回归：序列化输出 Dart wire 键名 'type'（而非 'mark_type'）。
    #[test]
    fn serializes_dart_wire_format() {
        let spec = TeamMarkSpec {
            mark_type: MarkTypeSpec::ElectricInduction,
            stacks: 3,
        };
        let json = serde_json::to_value(&spec).unwrap();
        assert_eq!(json["type"], "electric_induction", "类型键名应为 'type'");
        assert!(json.get("mark_type").is_none(), "不应输出 'mark_type' 键");
        assert_eq!(json["stacks"], 3);
    }

    /// stacks 缺省 1（对齐 Dart fromJson `?? 1`）。
    #[test]
    fn stacks_defaults_to_one() {
        let json = serde_json::json!({"type": "wet"});
        let spec: TeamMarkSpec = serde_json::from_value(json).unwrap();
        assert!(matches!(spec.mark_type, MarkTypeSpec::Wet));
        assert_eq!(spec.stacks, 1, "缺省层数应为 1（Dart 语义）");
    }

    /// round-trip：序列化→反序列化保持等价（含 dark_surge snake_case）。
    #[test]
    fn round_trip() {
        let spec = TeamMarkSpec {
            mark_type: MarkTypeSpec::DarkSurge,
            stacks: 4,
        };
        let json = serde_json::to_value(&spec).unwrap();
        let back: TeamMarkSpec = serde_json::from_value(json).unwrap();
        assert!(matches!(back.mark_type, MarkTypeSpec::DarkSurge));
        assert_eq!(back.stacks, 4);
    }
}