// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // ADR-449 D1：采集 worker 同 exe 隐藏模式——必须最先分支，不初始化 Tauri/WebView2/
    // 单实例锁（否则 worker 会与主进程抢 single-instance，或带起一整套 GUI 资源）。
    if loy_showdown_desktop_lib::is_capture_worker() {
        loy_showdown_desktop_lib::run_capture_worker();
    }
    loy_showdown_desktop_lib::run()
}