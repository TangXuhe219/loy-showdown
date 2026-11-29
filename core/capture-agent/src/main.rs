//! 采集 Agent 可执行入口（ADR-226 C-P0）。

use capture_agent::{bind_from_env, serve};

#[tokio::main]
async fn main() {
    // 日志默认 info（`RUST_LOG` 可覆盖）；只输出到 stdout，不落盘
    // （Agent 无数据持久化职责，诊断靠主应用日志 + 本进程 stdout）。
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .with_target(false)
        .init();

    let (bind, port) = bind_from_env();
    if let Err(e) = serve(&bind, port).await {
        tracing::error!(target: "loy::capture_agent", "启动失败：{e}");
        std::process::exit(1);
    }
}
