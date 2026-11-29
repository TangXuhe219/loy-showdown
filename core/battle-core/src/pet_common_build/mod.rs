//! 精灵常见配置（L1-018 数值规则单一真相源）。
//!
//! **实际实现效果**：为「实战模式对位分析」与「聚合端点」提供与平台无关的常见配置能力。
//! 目前包含通用模板兜底规则（[`template_resolver`]）；后续「常见配置三级降级」的
//! 降级决策若有平台无关部分，也收敛到本模块。
//!
//! 调用方：
//! - `battle-server`：常见配置聚合端点在「分享源无数据」时调用 [`resolve_template_build`] 兜底；
//! - 各端客户端：经 FFI / WASM 导出消费（禁止本地复刻规则表）。

pub mod template_resolver;

pub use template_resolver::{
    resolve_template_build, ResolvedTemplateBuild, IV_BOOST_VALUE, SPEED_NATURE_THRESHOLD,
};
