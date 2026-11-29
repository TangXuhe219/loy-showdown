/**
 * 设置页清缓存共享层（A15/B2 单源化，2026-10-02）——原 web SettingsPage 与
 * desktop SettingsPage 各持一份逐字同源实现（白名单判断 / 占用估算 / 清理执行），
 * desktop 侧注释自述「移植 web 版」靠人工同步（L1-016），本模块收敛为单一来源；
 * desktop 经 `@web/core/settingsStorage` 别名消费。
 *
 * 平台差异只剩两处，均由调用方供给：
 * - 白名单增量：desktop 多悬浮助手前缀（loyshowdown_desktop_assistant）与
 *   桌面网关键（loy_desktop_gateway_server_url），经参数传入超集；
 * - 通知机制：web showNotice / desktop toast，由调用方按返回结果自行渲染。
 */

import { safeStorage } from '../utils/safeStorage';

/** 持久化数据键前缀基线（loy.* 数据层各 store 持久键；loy_web_* 认证/主题）。
 *
 * 2026-10-22（ADR-182 相邻缺陷修复）：补 `loy_` 下划线族。原先只保留 `loy.` / `loy_web_`，
 * 导致**未上传队列** `loy_pvp_upload_queue_v1`（下划线命名）与账本去重键
 * `loy_ledger_auto_upload` / `loy_ledger_uploaded:*` 被「清缓存」直接删除——那不是可再生缓存，
 * 删了就是没上报的数据真丢。`loy_` 前缀一并保留（保留更多只会少清缓存，不会误删数据）。 */
export const BASE_PERSISTED_KEY_PREFIXES = ['loy.', 'loy_web_', 'loy_'];
/** 其余非前缀形态的持久化键基线（记住凭据 / i18n 语言检测） */
export const BASE_PERSISTED_KEYS = ['remembered_credentials', 'loyshowdown_language'];

/** 白名单命中判断（命中 = 清缓存时保留；平台增量键经参数并入） */
export function isPersistedKey(
  key: string,
  prefixes: string[] = BASE_PERSISTED_KEY_PREFIXES,
  keys: string[] = BASE_PERSISTED_KEYS,
): boolean {
  return prefixes.some((p) => key.startsWith(p)) || keys.includes(key);
}

/** 字节数可读化（对齐 Flutter settings_page.dart _cacheSizeText：B/KB/MB/GB） */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** localStorage 占用字节数估算（UTF-16 ≈ 2 字节/字符；estimate API 不可用时的兜底；存储不可用返回 0） */
export function localStorageBytes(): number {
  let total = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key == null) continue;
      total += (key.length + (localStorage.getItem(key)?.length ?? 0)) * 2;
    }
  } catch {
    // 存储不可用（隐私模式）：占用按 0 兜底，勿让估算路径抛错
  }
  return total;
}

/** 源占用估算（navigator.storage.estimate；不可用时回退 localStorage 字节数） */
export async function estimateUsage(): Promise<{ usage: number | null; localBytes: number }> {
  const localBytes = localStorageBytes();
  try {
    const estimate = await navigator.storage?.estimate?.();
    return { usage: typeof estimate?.usage === 'number' ? estimate.usage : null, localBytes };
  } catch {
    return { usage: null, localBytes };
  }
}

/** 清理缓存执行体（对齐 Flutter CacheCleanerService 语义：只清白名单外的可再生缓存键，
 *  不动持久化数据）。
 *
 * 返回：清理后源占用（调用方回写 UI 状态）+ 释放字节（优先 estimate 差值——含
 * IndexedDB/Cache 等源占用；estimate 粒度不足（差值 0）时回退 localStorage 实际
 * 清除字节，保证反馈不为空）。通知文案由调用方按 freed 自行渲染。 */
export async function cleanRenewableCache(
  prefixes: string[] = BASE_PERSISTED_KEY_PREFIXES,
  keys: string[] = BASE_PERSISTED_KEYS,
): Promise<{ afterUsage: number | null; freed: number }> {
  const before = await estimateUsage();
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key != null && !isPersistedKey(key, prefixes, keys)) safeStorage.removeItem(key);
  }
  const after = await estimateUsage();
  const estimateFreed =
    before.usage != null && after.usage != null ? Math.max(0, before.usage - after.usage) : 0;
  const localFreed = Math.max(0, before.localBytes - after.localBytes);
  return { afterUsage: after.usage, freed: estimateFreed > 0 ? estimateFreed : localFreed };
}
