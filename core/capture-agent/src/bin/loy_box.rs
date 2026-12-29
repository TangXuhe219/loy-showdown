//! 洛奕盒子：独立应用入口（ADR-426 D1）。
//!
//! 与主应用 loy_showdown 完全隔离：独立二进制、独立数据目录（Windows: %APPDATA%\loy-box）、
//! 独立端口（默认 49777），不读写主应用任何文件。
//!
//! 用法：
//!   loy-box.exe                              默认配置（仅本机，自动打开页面）
//!   loy-box.exe --print-config               打印数据目录与生效配置后退出
//!   loy-box.exe relay-arm --data-dir <目录> --iface <网卡> --target <IP> --parent <PID>
//!                                            （ADR-587 布防子进程；由主进程经 UAC 提权拉起，勿手动运行）
//!   LOY_BOX_DATA_DIR=D:\loy-box loy-box.exe  便携版：数据放指定目录

use capture_agent::box_app::{self, APP_NAME};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .with_target(false)
        .init();

    // ADR-587：布防子进程（经 UAC 提权运行；独立阻塞流程，不进盒子服务）。
    let mut argv = std::env::args().skip(1);
    if matches!(argv.next().as_deref(), Some("relay-arm")) {
        let code = match capture_agent::relay_win::parse_arm_args(argv) {
            Ok(args) => capture_agent::relay_win::run_arm_child(args),
            Err(error) => {
                tracing::error!(target: "loy::box", "布防子进程参数错误：{error}");
                2
            }
        };
        std::process::exit(code);
    }

    let dir = box_app::data_dir();
    let config = box_app::load_config(&dir);

    if std::env::args().any(|arg| arg == "--list-ifaces") {
        match capture_agent::capture_win::list_ifaces() {
            Ok(list) if list.is_empty() => println!("未发现可流量采集网卡"),
            Ok(list) => {
                for iface in list {
                    println!("{}\t{}", iface.name, iface.description);
                }
            }
            Err(error) => println!("不可用：{error}"),
        }
        return;
    }

    if std::env::args().any(|arg| arg == "--print-config") {
        println!("{APP_NAME} v{}", env!("CARGO_PKG_VERSION"));
        println!("数据目录: {}", dir.display());
        println!("配置: {}", serde_json::to_string_pretty(&config).unwrap_or_default());
        return;
    }

    tracing::info!(
        target: "loy::box",
        "{APP_NAME} v{} 启动：配置目录 {}",
        env!("CARGO_PKG_VERSION"),
        dir.display()
    );
    if let Err(error) = box_app::serve(config, dir).await {
        tracing::error!(target: "loy::box", "启动失败：{error}");
        std::process::exit(1);
    }
}
