use serde::{Deserialize, Serialize};

/// 天气类型的可序列化枚举，对应 battle_core.Weather。
///
/// JSON 契约与 Dart `WeatherSpec` 对齐：none/snow/sandstorm/rain/thunder/dreamland。
/// dreamland（霞光梦境，S5/ADR-202 B3）为新增值：旧客户端反序列化未知值会失败，
/// 服务端下发对局快照含该天气时旧端需升级（爆料期该天气仅来自未入库的筑梦，
/// 正式数据落地前不会出现在生产对局）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WeatherSpec {
    None,
    Snow,
    Sandstorm,
    Rain,
    Thunder,
    Dreamland,
}