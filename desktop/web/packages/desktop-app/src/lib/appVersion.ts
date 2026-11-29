/**
 * 桌面端客户端版本号（单一来源）。
 *
 * 用途：遥测 / 样本上报的 `app_version` 字段（服务端按客户端版本做样本溯源与灰度判定，
 * 见 L1-019 数据口径——版本号错标会让样本血缘失真）。
 *
 * 发布时同步更新：本文件 + `desktop/src-tauri/tauri.conf.json` + `desktop/src-tauri/Cargo.toml`
 * + `desktop/web/packages/desktop-app/package.json`（四处同版本，见 docs/ 发版流程）。
 */
export const DESKTOP_APP_VERSION = '1.1.1';
