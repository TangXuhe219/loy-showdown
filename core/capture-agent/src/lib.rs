//! Loy Showdown 采集 Agent（ADR-226 C-P0）。
//!
//! 独立进程持有采集能力，主应用（Tauri）/ 手机 HUD 经本机 HTTP 契约消费——
//! 解决 ADR-219 事故链的根因（采集驱动与桌面应用的进程/安装器耦合：
//! `wpcap.dll` 被应用占用 ⇒ 安装回滚；修复驱动要退应用；应用崩溃断采集）。
//!
//! **本批（C-P0）范围**：契约与服务骨架 + 配对/鉴权 + SSE 事件流 + 版本协商。
//! 采集实现尚未接入（`StubSource` 如实报 `idle`），接续批 C-P0b 迁移 Windows wpcap 链。
//!
//! 运行：
//! ```text
//! cargo run -p capture-agent                    # 127.0.0.1:49777
//! LOY_AGENT_BIND=0.0.0.0 cargo run -p capture-agent   # 跨机（手机连 PC）
//! LOY_AGENT_PORT=4931 cargo run -p capture-agent
//! ```

pub mod box_app;
pub mod capture_win;
pub mod box_registry;
pub mod contract;
pub mod http;
pub mod pairing;
pub mod relay_win;
pub mod source;

use std::sync::Arc;

use crate::http::AgentState;
use crate::source::StubSource;

/// 默认端口：避开同类工具 4942 与常见开发端口。
///
/// 2026-11-28 由 4930 改为 49777（ADR-426）：4930 落在 Windows Hyper-V/WSL 的
/// 保留端口区间（本机实测 4856-4955 被排除，bind 直接 10013），普通用户装完即失败。
/// 49777 不在常见保留段内；仍可经 LOY_AGENT_PORT 覆盖。
pub const DEFAULT_PORT: u16 = 49777;
/// 默认绑定：仅本机（跨机需显式设 `LOY_AGENT_BIND`）。
pub const DEFAULT_BIND: &str = "127.0.0.1";

/// 从环境变量读 (bind, port)。
pub fn bind_from_env() -> (String, u16) {
    let bind = std::env::var("LOY_AGENT_BIND")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_BIND.to_string());
    let port = std::env::var("LOY_AGENT_PORT")
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .unwrap_or(DEFAULT_PORT);
    (bind, port)
}

/// 启动服务（阻塞）。测试不调用（用 `http::router` 直连）。
pub async fn serve(bind: &str, port: u16) -> std::io::Result<()> {
    let source = Arc::new(StubSource::new());
    // 配对恒要求：即使同机也走一次配对——「任何本机进程都能读采集真值」不该是默认。
    let state = Arc::new(AgentState::new(source, true));
    let app = http::router(state);
    let addr = format!("{bind}:{port}");
    // 绑定失败的两种常见因：端口被系统保留区间排除（Windows Hyper-V/WSL 会预留成片端口，
    // 本机实测 4930/4933 就在排除区内（故默认端口已改 49777），或已有 Agent 在跑。
    // 这里给出**可操作**的下一步，而不是只把 errno 抛给用户。
    let listener = tokio::net::TcpListener::bind(&addr).await.map_err(|error| {
        match error.kind() {
            std::io::ErrorKind::PermissionDenied => tracing::error!(
                target: "loy::capture_agent",
                "端口 {port} 无法绑定：系统拒绝（Windows 常因该端口落在 Hyper-V/WSL 的保留区间）。                 请换端口重试，例如 LOY_AGENT_PORT=49777"
            ),
            std::io::ErrorKind::AddrInUse => tracing::error!(
                target: "loy::capture_agent",
                "端口 {port} 已被占用：可能已有 Agent 在运行；如需并行请设 LOY_AGENT_PORT"
            ),
            _ => {}
        }
        error
    })?;
    tracing::info!(
        target: "loy::capture_agent",
        "采集 Agent 已启动：http://{addr}（契约 v{}，采集状态 idle=本批未接驱动）",
        contract::CONTRACT_VERSION
    );
    if bind != DEFAULT_BIND {
        tracing::warn!(
            target: "loy::capture_agent",
            "已绑定 {bind}（跨机可达）：配对双因子（配对码 + 6 位确认码）是唯一门槛，\
             确认码只显示在本机——请勿在不可信网络使用"
        );
    }
    axum::serve(listener, app).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 默认配置：仅本机 + 固定端口（跨机必须显式开启，防误暴露）。
    #[test]
    fn defaults_are_local_only() {
        assert_eq!(DEFAULT_BIND, "127.0.0.1");
        assert_eq!(DEFAULT_PORT, 49777);
    }
}
