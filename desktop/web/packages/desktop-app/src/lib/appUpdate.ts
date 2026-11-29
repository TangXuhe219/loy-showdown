/**
 * 桌面端版本更新 service（ADR-069 桌面端消费）。
 *
 * 集中封装两个 Tauri 命令，禁止在页面内散落直调 invoke（见 L2-016「Tauri invoke
 * 必须封装为 service」）：
 * - [checkAppUpdate]：一次调用同时取「最低可运行版本门禁」与「最新可下载版本」；
 * - [openReleaseDownload]：用系统默认程序打开下载直链（Rust 侧已做 http(s) +
 *   公网 host 校验，前端不重复实现）。
 *
 * 语义分工（单一真相源在 Rust）：
 * - `updateRequired`：本地版本 < 服务端 `global_min_app_version` ⇒ 版本门禁（强更）；
 * - `hasUpdate`：本地版本 < `app_releases` 登记的最新版本 ⇒ **发现新版本**（可选更新）。
 * 两者可同时为真（最新版本同时也是最低要求），前端按「门禁优先」渲染。
 */

import { invoke } from '@tauri-apps/api/core';

/** 版本检查结果（字段名与 Rust `check_app_update` 返回一致）。 */
export interface AppUpdateCheckResult {
  /** 是否已配置服务器地址（未配置时无法检查，属正常离线态）。 */
  gatewayConfigured: boolean;
  /** 当前桌面端版本（来自 tauri.conf.json，经包信息读取）。 */
  localVersion: string;
  /** 服务端要求的最低可运行版本（空 = 未下发/拉取失败）。 */
  minVersion: string;
  /** 是否低于最低版本（版本门禁命中，启动时另有原生强更模态）。 */
  updateRequired: boolean;
  /** 检查失败原因（网络/解析）；离线静默，不阻断本地功能。 */
  error: string | null;
  /** 是否发现了比本地更新的版本（「发现新版本」入口据此展示）。 */
  hasUpdate: boolean;
  /** 最新版本号（无登记/无可用下载入口时为 null）。 */
  latestVersion: string | null;
  /** 登记平台（windows）。 */
  latestPlatform: string | null;
  /** 最新版本构建号。 */
  latestVersionCode: number | null;
  /** 安装包下载直链（http/https 绝对地址）。 */
  latestDownloadUrl: string | null;
  /** 更新说明（客户端更新弹窗正文）。 */
  latestReleaseNotes: string | null;
  /** 服务端是否标记为强制更新。 */
  latestIsForce: boolean | null;
}

/** 检查更新（复用 Rust 侧门禁逻辑：最低版本 + 最新版本一次拉取）。 */
export async function checkAppUpdate(): Promise<AppUpdateCheckResult> {
  return invoke<AppUpdateCheckResult>('check_app_update');
}

/**
 * 打开版本下载直链（系统默认浏览器）。
 *
 * Rust 侧已校验「仅 http/https + host 解析到公网地址」，校验失败会抛错；
 * 调用方需捕获并提示用户（不要静默吞掉，否则按钮看似无反应）。
 */
export async function openReleaseDownload(url: string): Promise<void> {
  await invoke('open_release_download', { url });
}
