/**
 * 存储位置服务层（ADR-182，2026-10-22）——Tauri 命令与重启动作的**唯一调用点**。
 *
 * 为什么单独一层：组件只渲染（L1-003），`invoke` 不得散落在页面里（L2-016）。
 * 返回值是 Rust 侧 `serde_json` 字符串，这里统一 parse + 容错，避免脏 JSON 把设置页打崩。
 */
import { invoke } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { isTauri } from './assistantCapture';

export interface StorageUsage {
  dataBytes: number;
  ledgerBytes: number;
  logBytes: number;
  profileBytes: number;
  webCacheBytes: number;
  tempBytes: number;
}

export interface StorageMigrationStatus {
  targetRoot: string;
  resetToDefault: boolean;
  startedAtMs: number;
  attempts: number;
  lastError: string | null;
}

export interface StorageInfo {
  custom: boolean;
  root: string;
  dataDir: string;
  logsDir: string;
  tempDir: string;
  profileDir: string;
  readOnly: boolean;
  problem: string | null;
  usage: StorageUsage;
  pendingMigration: StorageMigrationStatus | null;
  failedMigration: unknown;
}

export interface StorageMigrationReport {
  files: number;
  bytes: number;
  target: string;
  dataDir: string;
  resetToDefault: boolean;
}

function parseJson<T>(text: string, what: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`无法解析${what}返回数据`);
  }
}

const EMPTY_INFO: StorageInfo = {
  custom: false,
  root: '',
  dataDir: '',
  logsDir: '',
  tempDir: '',
  profileDir: '',
  readOnly: false,
  problem: null,
  usage: {
    dataBytes: 0,
    ledgerBytes: 0,
    logBytes: 0,
    profileBytes: 0,
    webCacheBytes: 0,
    tempBytes: 0,
  },
  pendingMigration: null,
  failedMigration: null,
};

/** 读取当前布局 + 分类占用（非 Tauri 环境返回空结构，调用方按需降级）。 */
export async function readStorageInfo(): Promise<StorageInfo> {
  if (!isTauri()) return EMPTY_INFO;
  const text = await invoke<string>('storage_info');
  const parsed = parseJson<StorageInfo>(text, '存储信息');
  return { ...EMPTY_INFO, ...parsed, usage: { ...EMPTY_INFO.usage, ...parsed.usage } };
}

/**
 * 段一迁移：把 data/logs/manual 复制到新位置并逐文件校验。
 * `target = null` ⇒ 迁回历史默认位置。**不切指针**——真正的切换发生在重启后。
 */
export async function migrateStorage(target: string | null): Promise<StorageMigrationReport> {
  const text = await invoke<string>('storage_migrate', { target });
  return parseJson<StorageMigrationReport>(text, '迁移');
}

/** 分类清理（仅可再生类别）：`temp` 运行期截图/原始帧，`webcache` WebView2 编译/网络缓存。 */
export async function clearStorageCategory(category: 'temp' | 'webcache'): Promise<number> {
  return invoke<number>('storage_clear_category', { category });
}

/** 重启应用（段二迁移在启动最早期、WebView 创建之前执行）。 */
export async function relaunchForStorage(): Promise<void> {
  await relaunch();
}
