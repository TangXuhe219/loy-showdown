/**
 * 对局账本上传（ADR-172 · Beta 数据管道，2026-10-20）。
 *
 * 口径：
 * - **默认包 = NDJSON + manifest + vision 结算截图**；`raw/` 协议帧默认不传（可能含会话令牌），
 *   只有显式 `includeRaw=true` 才带；
 * - 2026-12-26 用户裁定：**非反馈关联对局默认不上传**（普通对局只保留本地，按本地账本上限
 *   自动清理）；仅报错/反馈与强异常证据包上传；`loy_ledger_auto_upload` 默认关闭（历史
 *   opt-in 才为 true），`maybeAutoUploadLedger` 不再由结算流程调用；
 * - 一键上传：浮窗顶部 ⬆ / 主窗动作手动触发（同一账本成功过会跳过，`force=true` 可重传）；
 * - 服务端私有卷存储，仅 admin 列表/下载；Rust 侧打包上传，token 不落盘。
 */
import { invoke } from '@tauri-apps/api/core';
import { getGatewayApiBase } from '@web/api/desktopGate';
import { getAccessToken } from '@web/stores/authStore';
import { diagLog, isTauri } from './assistantCapture';

const AUTO_KEY = 'loy_ledger_auto_upload';
const UPLOADED_PREFIX = 'loy_ledger_uploaded:';
/** 本进程内去重（localStorage 之外再兜一层，防同一结算多次触发）。 */
const uploadedThisRun = new Set<string>();

export interface LedgerUploadResult {
  ok: boolean;
  status?: number;
  ledgerId?: string;
  battleId?: string | null;
  size?: number;
  sha256?: string;
  includeRaw?: boolean;
  files?: number;
  server?: string;
}

export function ledgerAutoUploadEnabled(): boolean {
  try {
    // 2026-12-26：默认关闭（非反馈对局不上传；仅显式 opt-in = '1' 才为 true）。
    return localStorage.getItem(AUTO_KEY) === '1';
  } catch {
    return false;
  }
}

export function setLedgerAutoUploadEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_KEY, enabled ? '1' : '0');
  } catch {
    /* 存储不可用时仅本次会话按默认值 */
  }
}

function uploadedKey(ledgerId: string): string {
  return `${UPLOADED_PREFIX}${ledgerId}`;
}

function alreadyUploaded(ledgerId: string): boolean {
  if (uploadedThisRun.has(ledgerId)) return true;
  try {
    return localStorage.getItem(uploadedKey(ledgerId)) === '1';
  } catch {
    return false;
  }
}

function markUploaded(ledgerId: string): void {
  uploadedThisRun.add(ledgerId);
  try {
    localStorage.setItem(uploadedKey(ledgerId), '1');
  } catch {
    /* 忽略 */
  }
}

/**
 * 上传一局账本 zip。
 *
 * @param ledgerId 指定账本（null = 当前/最近一局）；结算后自动上传必须传，防切局导错。
 * @param source auto_settle / manual_overlay / manual_main / report
 * @param includeRaw 是否包含 raw 协议帧（默认 false；仅深度排查时手动开启）
 * @param force 忽略“已上传”去重
 */
export async function uploadLedger(
  ledgerId: string | null,
  source: string,
  includeRaw = false,
  force = false,
): Promise<LedgerUploadResult | null> {
  if (!isTauri()) return null;
  if (ledgerId && !force && alreadyUploaded(ledgerId)) {
    diagLog('ledger', `上传跳过：账本 ${ledgerId} 已上传过（force 可重传）`);
    return null;
  }
  const accessToken = getAccessToken();
  if (!accessToken) {
    diagLog('ledger', '上传跳过：未登录（报错/账本上传需要登录）');
    return null;
  }
  const apiBase = getGatewayApiBase();
  if (!apiBase) {
    diagLog('ledger', '上传跳过：网关地址不可用（未配置服务器）');
    return null;
  }
  try {
    const raw = await invoke<string>('battle_ledger_upload', {
      ledgerId,
      includeRaw,
      apiBase,
      accessToken,
      source,
    });
    const result = JSON.parse(raw) as LedgerUploadResult;
    if (result.ledgerId) markUploaded(result.ledgerId);
    diagLog(
      'ledger',
      `账本上传成功：${result.ledgerId ?? '-'} ${Math.round((result.size ?? 0) / 1024)}KB ` +
        `sha=${(result.sha256 ?? '').slice(0, 12)}… raw=${result.includeRaw === true} source=${source}`,
    );
    return result;
  } catch (e) {
    diagLog('ledger', `账本上传失败（本地导出保留）：${String(e)}`);
    return null;
  }
}

/** 结算后自动上传（10s 导出完成后调用；受自动开关/去重门禁）。 */
/**
 * 结算后自动上传（2026-12-26 起**不再由结算流程调用**；默认关闭，仅历史 opt-in
 * `loy_ledger_auto_upload='1'` 时手动调用才会生效；普通对局只保留本地）。
 */
export async function maybeAutoUploadLedger(ledgerId: string): Promise<void> {
  if (!ledgerAutoUploadEnabled()) {
    diagLog('ledger', '自动上传已关闭（默认不上传非反馈对局；仅本地保留）');
    return;
  }
  await uploadLedger(ledgerId, 'auto_settle', false, false);
}
