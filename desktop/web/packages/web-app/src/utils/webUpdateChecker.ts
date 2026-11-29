/// <reference types="vite/client" />

/**
 * Web 版本探针（自动更新检测）
 *
 * 遵循 ADR-Web-017（2026-10-14 交互修订）：应用层版本探针。
 * 启动时和定时探测 version.json，发现新版本**不再自动硬刷新**——广播事件由
 * UpdateBanner 呈现「新版本可用」轻提示，用户点击才清缓存并刷新（评价等长
 * 交互会话不被打断；对局入口版本阻断仍即时生效）。
 *
 * ✅ 符合 L1-001（高层依赖低层，工具层收口）
 * ✅ 符合 L1-002（web_update_checker 置于 utils 层）
 * ✅ 符合 L1-007/008（build_id 经构建期注入，无硬编码）
 * ✅ 符合 ADR-Web-017
 */

// 构建期注入的版本 ID（由 VITE_APP_BUILD_ID 环境变量传入）
const BUILD_ID = import.meta.env.VITE_APP_BUILD_ID || 'dev';

const CHECK_INTERVAL = 5 * 60 * 1000; // 5 分钟（tick 频率；实际探测受失败退避约束）

// ── 探针失败退避（AN，对齐 update_check_provider.dart:340-395）──
// 退避区间（秒，封顶在最后一个值；对齐 _backoffIntervals = [30, 120, 600]）
const BACKOFF_INTERVALS_S = [30, 120, 600];
const BACKOFF_KEY = 'loy.webUpdateCheck.v1';

// ── 「同版本只提示一次」忽略态（2026-11-05 修复）──
// 原实现每次 5 分钟 tick 都会重新广播事件，用户点 × 忽略后下一轮又弹出来
// （用户实机反馈「一直弹更新」）。改为按目标 build_id 记住忽略态：同一目标
// 不再打扰，检测到更新的 build_id 时重新提示。
const DISMISS_KEY = 'loy.webUpdateDismissed.v1';

interface UpdateBackoffState {
  /** 连续失败次数（成功后重置为 0；对齐 check_update_retry_count） */
  retryCount: number;
  /** 最近一次探测完成时间 ms（对齐 last_check_update_time） */
  lastCheckMs: number;
}

function loadBackoffState(): UpdateBackoffState {
  try {
    const raw = localStorage.getItem(BACKOFF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as UpdateBackoffState;
      if (typeof parsed.retryCount === 'number' && typeof parsed.lastCheckMs === 'number') return parsed;
    }
  } catch { /* 坏数据按无失败记录处理 */ }
  return { retryCount: 0, lastCheckMs: 0 };
}

function saveBackoffState(state: UpdateBackoffState): void {
  try {
    localStorage.setItem(BACKOFF_KEY, JSON.stringify(state));
  } catch { /* 尽力而为 */ }
}

/** 探测成功 → 重置退避计数（对齐 _resetBackoff：写 0 并刷新 lastCheck） */
function resetBackoff(): void {
  saveBackoffState({ retryCount: 0, lastCheckMs: Date.now() });
}

/** 探测失败 → 失败计数 +1（对齐 _recordFailure） */
function recordBackoffFailure(prev: UpdateBackoffState): void {
  saveBackoffState({ retryCount: prev.retryCount + 1, lastCheckMs: Date.now() });
}

/** 距上次失败未满当前退避时长 → 跳过本轮探测（对齐 _shouldSkipDueToBackoff） */
function shouldSkipDueToBackoff(): boolean {
  const st = loadBackoffState();
  if (st.retryCount <= 0) return false;
  const idx = Math.min(st.retryCount - 1, BACKOFF_INTERVALS_S.length - 1);
  return Date.now() - st.lastCheckMs < BACKOFF_INTERVALS_S[idx] * 1000;
}

interface VersionInfo {
  build_id: string;
}

/** 记录「用户已忽略」的目标版本（同一目标不再重复提示）。 */
export function dismissWebUpdate(buildId: string): void {
  try {
    localStorage.setItem(DISMISS_KEY, buildId);
  } catch { /* 尽力而为 */ }
}

/** 该目标版本是否已被用户忽略。 */
function isDismissed(buildId: string): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === buildId;
  } catch {
    return false;
  }
}

/** 语义版本比较（`2.0.64` 形态）；解析失败退回字符串不等判定。 */
function isOlderVersion(local: string, remote: string): boolean {
  const a = local.split('.').map(Number);
  const b = remote.split('.').map(Number);
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return local !== remote;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

/** 广播新版本事件（已被用户忽略的同一目标不重复打扰）。 */
function emitUpdate(latestBuildId: string): void {
  if (isDismissed(latestBuildId)) return;
  window.dispatchEvent(
    new CustomEvent(WEB_UPDATE_EVENT, { detail: { latestBuildId } }),
  );
}

/** 获取服务端最新版本信息 */
async function fetchVersion(): Promise<VersionInfo | null> {
  try {
    // 部署于子路径 /app/（vite base），必须带 BASE_URL 前缀请求 /app/version.json；
    // 此前绝对路径 /version.json 落入 nginx location / 反代 battle-server → 401（2026-08-31 修复）
    const response = await fetch(`${import.meta.env.BASE_URL}version.json`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/** 新版本可用事件（UpdateBanner 监听；detail = 服务端最新 build_id）。 */
export const WEB_UPDATE_EVENT = 'loy:web-update-available';

/** 用户点击「立即更新」时执行：清 SW + 清缓存 + 硬刷新（原自动刷新逻辑，
 * 2026-10-14 改由用户触发——评价/对局等长交互会话不再被探针打断）。 */
export async function applyWebUpdate(): Promise<void> {
  // 清理 Service Worker 缓存
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((r) => r.unregister()));
  } catch { /* 忽略 */ }

  // 清理 Cache Storage
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch { /* 忽略 */ }

  // 强制硬刷新（绕过 HTTP 缓存）
  window.location.reload();
}

/** 检查版本并广播新版本事件（2026-10-14 修订：不自动刷新） */
async function checkAndReload(): Promise<void> {
  // 开发模式不检查
  if (BUILD_ID === 'dev') return;

  // 探针失败退避（AN）：连续失败时按区间递增跳过，成功即重置（对齐 update_check_provider.dart）
  if (shouldSkipDueToBackoff()) return;

  const version = await fetchVersion();
  if (!version) {
    recordBackoffFailure(loadBackoffState());
    return;
  }
  resetBackoff();

  if (version.build_id !== BUILD_ID) {
    console.log(
      `[WebUpdateChecker] 检测到新版本: ${version.build_id} (当前: ${BUILD_ID})，等待用户确认更新`,
    );
    // 2026-10-14 用户实机反馈修订：原 5 分钟探针发现新版本即清缓存硬刷新，评价
    // （刷卡弹窗）等长交互会话被整页打断。改为广播事件 → UpdateBanner 右下角
    // 轻提示，用户点击才 applyWebUpdate；对战入口的 checkWebUpdateBlocked
    // 版本阻断（强一致性场景）保持不变。
    emitUpdate(version.build_id);
  }
}

/**
 * 数据包热更检测（B 方案 · Web 端，2026-11-02；2026-11-05 修复误报）
 *
 * Web 的「重启」= 刷新页面，因此复用同一 WEB_UPDATE_EVENT + WebUpdateBanner：
 * 页面构建内 `data/manifest.json` 的数据包版本落后于服务端 `/data/active`
 * 即视为「新数据已就绪」，用户点击后走 applyWebUpdate（清缓存 + 硬刷新）。
 *
 * ⚠️ 2026-11-05 修复（用户实机反馈「web 一直弹更新」）：
 * 原实现拿 `manifest.build_id` 与 `active.data_build_id` 直接比对，但二者是
 * **两套命名空间**——前者是导出器写入的 UTC 时间戳（如 20261105080536），
 * 后者是发布脚本 bump 时传入的 git 短 SHA（如 1ca5484df）。两者结构上不可能
 * 相等 → 每 5 分钟必弹一次，且刷新页面后随包 manifest 不变 → 永远弹不完。
 * 改为比较语义版本 `manifest.pack_version` ↔ `active.version`（2.0.64 形态），
 * 只在本端确实落后时提示；版本字段缺失时按「无更新」静默（不猜、不误报）。
 *
 * 与应用版本探针（version.json）互补：
 *   - 应用版本变更 → 需要更新前端代码
 *   - 数据包变更 → 只需重新拉 data/*.json（同一刷新动作即可覆盖两者）
 *
 * 静默容错：任一请求失败按「无更新」处理，不打断用户（对齐热更链路口径）。
 */
async function checkDataPack(): Promise<void> {
  // Windows（Tauri）环境：数据包热更由主进程 `data_pack_updater` 处理
  // （invoke `check_data_pack`），不走同域 fetch —— 相对路径 /api 在 Tauri 下无效。
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return;
  try {
    const [localRes, remoteRes] = await Promise.all([
      fetch(`${import.meta.env.BASE_URL}data/manifest.json`, { cache: 'no-store' }),
      fetch('/api/data/active', {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      }),
    ]);
    if (!localRes.ok || !remoteRes.ok) return;
    const local = (await localRes.json()) as { pack_version?: string };
    const remote = (await remoteRes.json()) as {
      active?: boolean;
      data_build_id?: string;
      version?: string;
    };
    if (!remote.active) return;
    // 语义版本缺失 → 静默（宁可漏报也不误报：误报会变成永久打扰）。
    if (!local.pack_version || !remote.version) return;
    if (!isOlderVersion(local.pack_version, remote.version)) return;
    console.log(
      `[WebUpdateChecker] 数据包落后: ${remote.version} (当前: ${local.pack_version})，等待用户确认刷新`,
    );
    emitUpdate(remote.version);
  } catch {
    /* 静默：离线/接口异常不打扰 */
  }
}

/** 启动版本探针 */
export function startWebUpdateChecker(): void {
  // 首帧后立即检查
  checkAndReload();
  // B 方案：数据包版本检测（与应用版本探针并行，共用同一提示与刷新动作）
  void checkDataPack();

  // 定时轮询（长时间挂机的用户也能感知更新）
  setInterval(() => {
    checkAndReload();
    void checkDataPack();
  }, CHECK_INTERVAL);
}

// ── 对战入口版本校验（B19，对齐 Flutter battle_entry._blockedByVersionMismatch） ──

/** 对战入口版本校验结果 */
export interface WebVersionCheckResult {
  /** true = 服务端已有新 build，应阻断在线对战入口并提示刷新 */
  blocked: boolean;
  /** 服务端最新 build_id（blocked 时返回） */
  latestBuildId?: string;
}

/**
 * 查询当前页面是否落后于服务端版本（不自动刷新，供对战入口阻断提示）。
 * 语义对齐 Flutter：探测失败/未完成（离线）→ 乐观放行；发现新版本 → 阻断。
 * 全局自动硬刷新探针（startWebUpdateChecker）保持不变，二者互补。
 */
export async function checkWebUpdateBlocked(): Promise<WebVersionCheckResult> {
  // 开发模式无 build_id 概念，不阻断
  if (BUILD_ID === 'dev') return { blocked: false };

  const version = await fetchVersion();
  if (!version) return { blocked: false };
  if (version.build_id !== BUILD_ID) return { blocked: true, latestBuildId: version.build_id };
  return { blocked: false };
}