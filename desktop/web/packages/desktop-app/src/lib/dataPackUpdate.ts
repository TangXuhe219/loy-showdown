/**
 * 数据包热更（Windows 端 · ADR-256 P3）
 *
 * Tauri `invoke` 的唯一收口点（L2-016：禁止散落直调）。
 *
 * 语义对齐 Android `PetRepository.pendingHotfixBuildId`：
 * - `checkDataPack()`：让主进程查服务端并下载（12h 节流在 Rust 侧），
 *   返回「已就绪待重启」的 build_id（null = 无更新 / 失败静默）
 * - `pendingDataPack()`：跨进程持久判据（上次下载完但一直没重启）
 * - `restartForDataPack()`：立即重启应用让热更库生效
 *
 * 失败一律静默返回 null：离线/接口异常不打扰用户（对齐热更链路口径）。
 */
import { invoke } from '@tauri-apps/api/core';

/** 检查并下载数据包；返回待重启 build_id（null = 无更新或失败）。 */
export async function checkDataPack(): Promise<string | null> {
  try {
    const id = await invoke<string | null>('check_data_pack');
    return id ?? null;
  } catch (e) {
    console.warn('[dataPackUpdate] check 失败（静默）:', e);
    return null;
  }
}

/** 当前是否「已下载待重启」（启动时调用，读持久状态）。 */
export async function pendingDataPack(): Promise<string | null> {
  try {
    const id = await invoke<string | null>('pending_data_pack');
    return id ?? null;
  } catch (e) {
    console.warn('[dataPackUpdate] pending 查询失败（静默）:', e);
    return null;
  }
}

/** 立即重启应用（让已就绪的数据包生效）。失败静默（含后端防风暴闸拒绝）。 */
export async function restartForDataPack(): Promise<void> {
  try {
    await invoke('restart_for_data_pack');
  } catch (e) {
    console.warn('[dataPackUpdate] 重启失败（静默）:', e);
  }
}
