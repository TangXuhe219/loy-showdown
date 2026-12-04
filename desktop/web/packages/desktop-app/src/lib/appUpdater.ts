/**
 * 桌面端**应用内更新** service（2026-10-21，beta 高频发版）。
 *
 * 链路：Tauri updater plugin 读取 `tauri.conf.json > plugins.updater.endpoints`
 * （`https://dist.loyshowdown.com/windows/beta/latest.json`）→ 版本比较 → 下载
 * `.nsis.zip` updater 包 → minisign 签名校验（公钥在 tauri.conf）→ 静默/被动安装 →
 * 应用重启。整条链路不需要用户去网页下载安装包。
 *
 * 边界（L2-016）：插件调用只在本 service 内，页面/组件不得直调 `@tauri-apps/plugin-updater`。
 *
 * 失败语义：**启动检查失败必须静默**（离线/服务端未发布属常态，不打扰用户）；
 * 只有用户主动点「立即更新」时的失败才需要上屏（由调用方捕获展示）。
 */
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './assistantCapture';

/** 服务端宣告的可用更新（展示用最小切片）。 */
export interface AvailableAppUpdate {
  /** 新版本号（semver，如 1.0.20）。 */
  version: string;
  /** 更新说明（latest.json 的 notes；空串 = 未提供）。 */
  notes: string;
  /** 发布时间（RFC3339；null = 未提供）。 */
  date: string | null;
}

/** 下载进度（total 未知时按 null 处理，UI 只显示已下载 MB）。 */
export interface AppUpdateProgress {
  downloaded: number;
  total: number | null;
}

/** `check()` 拿到的更新句柄（Rust 侧资源，安装/关闭后释放）。 */
let pendingUpdate: Update | null = null;

/** 检查是否有新版本。非 Tauri（纯浏览器 dev）恒 null；网络/解析错误向上抛，由调用方决定静默或提示。 */
export async function checkForAppUpdate(timeoutMs = 8000): Promise<AvailableAppUpdate | null> {
  if (!isTauri()) return null;
  const update = await check({ timeout: timeoutMs });
  if (!update) {
    pendingUpdate = null;
    return null;
  }
  pendingUpdate = update;
  return {
    version: update.version,
    notes: (update.body ?? '').trim(),
    date: update.date ?? null,
  };
}

/**
 * 下载并安装已发现的更新。
 *
 * Windows 语义（plugin 文档）：下载完成并拉起安装器后**进程退出**，安装器以 passive
 * 模式完成安装并按 `restartAfterInstall`（默认 true）重启应用——因此正常路径不会返回。
 * macOS/Linux 需调用方在 resolve 后 `relaunchAfterUpdate()`（保留能力，当前目标仅 Windows）。
 */
export async function installPendingAppUpdate(
  onProgress: (p: AppUpdateProgress) => void,
): Promise<void> {
  const update = pendingUpdate;
  if (!update) throw new Error('没有待安装的更新（请重新检查更新）');
  // ADR-449 D2：安装器退出发生在 updater 插件内部（不走 tray/close_behavior），
  // 先 arm 退出守护——采集线程卡内核时也能保证 worker/WebView2 被清理，不留给下一实例白屏。
  await invoke('assistant_arm_exit_guard', { source: 'app_updater' }).catch(() => {
    /* 旧壳无此命令：不影响更新主流程 */
  });
  let downloaded = 0;
  let total: number | null = null;
  await update.downloadAndInstall(
    (event) => {
      if (event.event === 'Started') {
        total = event.data.contentLength ?? null;
        onProgress({ downloaded: 0, total });
      } else if (event.event === 'Progress') {
        downloaded += event.data.chunkLength;
        onProgress({ downloaded, total });
      }
    },
    // passive：显示安装器进度条（不要求用户点下一步）；装完自动重启。
    { restartAfterInstall: true },
  );
  pendingUpdate = null;
}

/** 非 Windows 平台的收尾（Windows 由安装器重启，调用不到这里）。 */
export async function relaunchAfterUpdate(): Promise<void> {
  await relaunch();
}

/** 释放句柄（用户选择「稍后」且不再需要本实例时）。 */
export async function closePendingAppUpdate(): Promise<void> {
  const update = pendingUpdate;
  pendingUpdate = null;
  try {
    await update?.close();
  } catch {
    /* 资源已释放/旧壳：忽略 */
  }
}
