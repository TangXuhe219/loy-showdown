/// 属性克制解析器类型。
///
/// 函数签名：`fn(attack_type: &str, defender_types: &[String]) -> f64`
/// - 返回克制倍率（1.0 = 普通，2.0 = 克制，0.5 = 抵抗）
/// - 由外部注入（避免 battle_core 反向依赖 app 层）
pub type TypeEffectivenessResolver = fn(&str, &[String]) -> f64;