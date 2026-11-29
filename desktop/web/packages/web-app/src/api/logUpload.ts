/**
 * 一键日志包上传（ADR-365）。
 *
 * 实际实现效果：
 * - 桌面（Tauri）：`invoke('assistant_logs_upload', …)` → Rust 侧打包（日志窗口 + 构建身份 +
 *   最近一局账本 + 🐞 快照）并 multipart 上传到 `POST /log-uploads`，返回上传编号；
 * - 浏览器 Web：没有本地日志/账本可采（平台限制，显式返回 `unsupported`，不伪造空包）；
 * - 错误分型（未登录 / 未开通内测 / 包过大 / 网络 / 其它）供 UI 给出不同文案；
 * - 上传失败时 Rust 会保留本地 zip 并把路径带在错误里（不静默丢证据）。
 *
 * 为什么放在 web-app：`FeedbackPage`（web+桌面共用）与 `SettingsPage`（桌面）都要用，
 * 父层放 web-app 才能被 `@web/*` 同时消费（L1-016 隔离变化点，避免两套上传实现）。
 *
 * ✅ 符合 L1-003（UI 只渲染）、L1-013（IO 经 Rust 接口）、L1-016（单点实现）
 */
import { getAccessToken } from '../stores/authStore';
import { getGatewayApiBase } from './desktopGate';

/** Tauri 运行时探测（与 FeedbackPage / damageCore 同口径：只看 __TAURI_INTERNALS__）。 */
type TauriInternals = {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
};

export function isDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__?.invoke);
}

export interface LogUploadRequest {
  /** 用户填的一句话描述（可选；进包内 meta 与服务端 note）。 */
  note?: string;
  /** 入口来源（服务端筛选用）。 */
  source?: 'feedback' | 'settings' | 'unknown';
  /** 是否附带最近一局账本（默认 true，不含 raw 协议帧）。 */
  includeLedger?: boolean;
  /** 是否附带最新 🐞 报错快照（默认 true）。 */
  includeSnapshot?: boolean;
  /** 展示版本（缺省由 Rust 回落到 CARGO_PKG_VERSION）。 */
  appVersion?: string;
  /** 构建 id（桌面构建产物注入；缺省空串）。 */
  buildId?: string;
  /** 日志窗口上限（字节；默认 20MB，Rust 侧再夹到 1~32MB）。 */
  logMaxBytes?: number;
}

export interface LogUploadResult {
  ok: boolean;
  uploadId: string;
  size: number;
  sha256: string;
  files: string[];
  logBytes: number;
  truncated: boolean;
  ledgerId: string | null;
  ledgerNote: string | null;
  snapshotIncluded: boolean;
}

export type LogUploadErrorCode =
  | 'unsupported'
  | 'not_logged_in'
  | 'no_gateway'
  | 'not_entitled'
  | 'too_large'
  | 'network'
  | 'failed';

export class LogUploadError extends Error {
  readonly code: LogUploadErrorCode;
  readonly detail: string;

  constructor(code: LogUploadErrorCode, detail: string) {
    super(detail);
    this.name = 'LogUploadError';
    this.code = code;
    this.detail = detail;
  }
}

/** Rust 侧错误串 → 可区分文案的错误码（UI 据此给「需要内测资格 / 包太大 / 网络」等提示）。 */
function classify(detail: string): LogUploadErrorCode {
  if (/HTTP 401/i.test(detail)) return 'not_logged_in';
  if (/HTTP 403/i.test(detail)) return 'not_entitled';
  if (/HTTP 413/i.test(detail) || /PAYLOAD_TOO_LARGE/i.test(detail)) return 'too_large';
  if (/上传失败：|无法连接|timed out|connection/i.test(detail)) return 'network';
  return 'failed';
}

/**
 * 上传一键日志包。
 *
 * 失败一律抛 `LogUploadError`（调用方按 `code` 出文案）；浏览器 Web 抛 `unsupported`。
 */
export async function uploadLogBundle(req: LogUploadRequest = {}): Promise<LogUploadResult> {
  if (!isDesktopRuntime()) {
    throw new LogUploadError('unsupported', '浏览器端无法读取本地运行日志（平台限制）');
  }
  const token = getAccessToken();
  if (!token) {
    throw new LogUploadError('not_logged_in', '未登录');
  }
  const apiBase = getGatewayApiBase();
  if (!apiBase) {
    throw new LogUploadError('no_gateway', '网关地址不可用（未配置服务器）');
  }
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  const invoke = internals?.invoke;
  if (!invoke) {
    throw new LogUploadError('unsupported', '桌面运行时不可用');
  }
  try {
    const raw = await invoke('assistant_logs_upload', {
      note: req.note ?? '',
      source: req.source ?? 'unknown',
      includeLedger: req.includeLedger !== false,
      includeSnapshot: req.includeSnapshot !== false,
      appVersion: req.appVersion ?? '',
      buildId: req.buildId ?? '',
      logMaxBytes: req.logMaxBytes,
      apiBase,
      accessToken: token,
    });
    const parsed = typeof raw === 'string' ? (JSON.parse(raw) as LogUploadResult) : (raw as LogUploadResult);
    return parsed;
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new LogUploadError(classify(detail), detail);
  }
}
