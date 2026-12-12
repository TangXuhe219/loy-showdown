//! ADR-469b / issue #149：随包价值网 ONNX 的**字节读取命令**（Tauri IPC 原始二进制通道）。
//!
//! 背景：打包装机态（Tauri WebView2）同源内 `/wasm/*` 全 200，而 `/models/*.onnx` 全 404
//! ——桌面壳的 http 静态资产服务层不含 `models/` 目录（构建期 dist 有模型，出包闸 5/5）。
//! 修复思路：模型字节不经 http 层，主窗经 `invoke('read_bundled_model_bytes', { rel })`
//! 直接拿 `ArrayBuffer`，再喂给主窗/Worker 的值网 loader；http 保留为回退。
//!
//! **白名单（安全边界）**：只允许下面三个 posix 相对路径，其余一律 `model_not_allowed:<rel>`；
//! 另外显式拒绝含 `..` 的输入（防路径穿越，双保险）。
//!
//! **同步义务（单一真相源镜像）**：本文件的 `ALLOWED_MODEL_REL_PATHS` 是 TS 侧
//! `desktop/web/packages/web-app/src/wasm/netBytes.ts::BUNDLED_MODEL_REL_PATHS` 的镜像。
//! 新增/改名模型必须两处同步，否则 JS 端会收到 `model_not_allowed`。
//!
//! 解析复用 `lib.rs::find_resource_file`（dev 项目根 → resource_dir → exe 同级三级通道），
//! 不另写路径推导（L1-016）。读失败回传**已解析的绝对路径**，便于装机态定位（L1-019）。

use tauri::ipc::Response;
use tauri::AppHandle;

/// 允许读取的随包模型 posix 相对路径（与 TS `BUNDLED_MODEL_REL_PATHS` 同步，见模块头）。
pub const ALLOWED_MODEL_REL_PATHS: [&str; 3] = [
    "models/value_net_v2_3008_observed_cell.onnx",
    "models/value_net_v2_3008_observed.onnx",
    "models/value_net_v2_3008.onnx",
];

/// 读取随包价值网模型字节（零 JSON 包装：JS 侧 invoke 得到 `ArrayBuffer`）。
///
/// 失败形态（均为字符串 Err，主窗/Worker 按需记录）：
/// - `model_not_allowed:<rel>`：不在白名单 / 含 `..`；
/// - `model_not_found:<rel>`：三级通道都找不到文件；
/// - `model_read_failed:<abs_path>:<io_err>`：找到但读取失败（带绝对路径，可观测）。
#[tauri::command]
pub fn read_bundled_model_bytes(app: AppHandle, rel: String) -> Result<Response, String> {
    if rel.contains("..")
        || !ALLOWED_MODEL_REL_PATHS
            .iter()
            .any(|allowed| *allowed == rel)
    {
        return Err(format!("model_not_allowed:{rel}"));
    }
    let path =
        crate::find_resource_file(&app, &rel).ok_or_else(|| format!("model_not_found:{rel}"))?;
    let bytes = std::fs::read(&path)
        .map_err(|e| format!("model_read_failed:{}:{e}", path.to_string_lossy()))?;
    Ok(Response::new(bytes))
}
