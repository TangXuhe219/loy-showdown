/**
 * 客户端自动诊断汇总（ADR-199 §4）。
 *
 * 实际效果：
 * - 采集点调用 `reportDiagnostic()`：先做**归一化 + 指纹 + 5 分钟去重**，再进本地 spool；
 * - spool 有界（50 条 / 20MB 量级 / 7 天），入队即尝试 flush；另每 5 分钟后台重试；
 * - 失败按指数退避（30s → 6h），401/403 长退避（登录态问题），400/413 丢弃该批（数据非法）；
 * - 上传端点 `POST /diagnostics/reports`（JWT + Beta 闸），服务端按 fingerprint 聚合。
 *
 * 隐私红线（ADR-172 §四 / ADR-199 §4.8）：
 * - **不上传原始帧、会话令牌、账号 id 原文**；只传归一化事实（事件/摘要/计数/版本）；
 * - context 的敏感键递归掩码；字符串走 `sanitizeText`（Bearer / JWT / token= / playerId= 等）；
 * - 显示名/精灵名/技能名保留（诊断定位需要）。
 */

import { submitDiagnosticBatch, type DiagnosticReportItem } from '@web/api/diagnostics';
import { DESKTOP_APP_VERSION } from './appVersion';

const SPOOL_KEY = 'loy.diagnostics.spool.v1';
const META_KEY = 'loy.diagnostics.meta.v1';
/** spool 上限（条 / 7 天）。 */
const MAX_ITEMS = 50;
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** 同指纹去重窗口（同一问题 5 分钟内只入队一次）。 */
const DEDUPE_MS = 5 * 60 * 1000;
/** 单批上行条数（服务端上限 50）。 */
const MAX_BATCH = 20;
/** 后台重试间隔。 */
const BACKGROUND_FLUSH_MS = 5 * 60 * 1000;
/** 退避上限。 */
const MAX_BACKOFF_MS = 6 * 3600 * 1000;

/** 敏感键（与 assistantBattleMirror.REPORT_SECRET_KEYS 同口径；本模块自持避免循环依赖）。 */
const SECRET_KEY_RE =
  /^(playerId|player_id|uin|roleId|role_id|accountId|account_id|qq|token|secret|password|authorization)$/i;

/** 字符串级敏感模式（日志/摘要脱敏）。 */
const SECRET_TEXT_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***'],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g, '***JWT***'],
  [/(token|password|secret|api_key|authorization)\s*=\s*[^\s,;&]+/gi, '$1=***'],
  [/(playerId|player_id|uin|roleId|role_id|accountId|account_id|qq)\s*=\s*\d{4,}/gi, '$1=***'],
];

/** 归一化摘要（数字/十六进制全部抹掉，让同一类问题落同一指纹）。 */
function normalizeSummary(text: string): string {
  return text
    .replace(/0x[0-9a-f]+/gi, '#')
    .replace(/\b[0-9a-f]{8,}\b/gi, '#')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function sanitizeText(text: string): string {
  let out = text;
  for (const [re, replacement] of SECRET_TEXT_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

/** 递归脱敏（对象/数组/字符串）。 */
function redactValue(value: unknown, key = ''): unknown {
  if (value == null) return value;
  if (SECRET_KEY_RE.test(key)) return '***';
  if (typeof value === 'string') return sanitizeText(value);
  if (typeof value === 'number') return SECRET_KEY_RE.test(key) ? '***' : value;
  if (Array.isArray(value)) return value.map((item) => redactValue(item));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValue(v, k);
    }
    return out;
  }
  return value;
}

/** spool 条目（本地持久化；`id` 用于上行成功后精确剔除）。 */
interface SpoolItem {
  id: string;
  fingerprint: string;
  event: string;
  level: 'info' | 'warning' | 'error';
  summary: string;
  context: Record<string, unknown>;
  bundle?: unknown;
  created_at: number;
}

interface FlushMeta {
  failures: number;
  nextAt: number;
  lastError?: string;
}

function loadSpool(): SpoolItem[] {
  try {
    const raw = localStorage.getItem(SPOOL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SpoolItem[]) : [];
  } catch {
    return [];
  }
}

function saveSpool(items: SpoolItem[]): void {
  try {
    localStorage.setItem(SPOOL_KEY, JSON.stringify(items));
  } catch {
    /* 配额满：丢最旧一半后重试一次 */
    try {
      localStorage.setItem(SPOOL_KEY, JSON.stringify(items.slice(-Math.floor(MAX_ITEMS / 2))));
    } catch {
      /* 仍失败：放弃持久化，本进程内仍会尝试上行 */
    }
  }
}

function loadMeta(): FlushMeta {
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return { failures: 0, nextAt: 0 };
    const parsed = JSON.parse(raw) as Partial<FlushMeta>;
    return {
      failures: typeof parsed.failures === 'number' ? parsed.failures : 0,
      nextAt: typeof parsed.nextAt === 'number' ? parsed.nextAt : 0,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : undefined,
    };
  } catch {
    return { failures: 0, nextAt: 0 };
  }
}

function saveMeta(meta: FlushMeta): void {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    /* ignore */
  }
}

function prune(items: SpoolItem[]): SpoolItem[] {
  const cutoff = Date.now() - MAX_AGE_MS;
  const fresh = items.filter((item) => item.created_at >= cutoff);
  return fresh.length > MAX_ITEMS ? fresh.slice(fresh.length - MAX_ITEMS) : fresh;
}

/** 采集点入口：归一化 → 指纹 → 去重 → 入 spool → 触发一次 flush（不 await）。 */
export function reportDiagnostic(input: {
  event: string;
  level?: 'info' | 'warning' | 'error';
  summary: string;
  context?: Record<string, unknown>;
  bundle?: unknown;
}): void {
  if (typeof localStorage === 'undefined') return;
  const level = input.level ?? 'warning';
  const summary = sanitizeText(input.summary).slice(0, 2000);
  const normalized = normalizeSummary(summary);
  const parserRev =
    typeof input.context?.parser_rev === 'string' ? input.context.parser_rev : '';
  const fingerprint = `${input.event}|${normalized}|${parserRev}|${DESKTOP_APP_VERSION}`;
  const now = Date.now();
  const items = loadSpool();
  const duplicate = items.some(
    (item) => item.fingerprint === fingerprint && now - item.created_at < DEDUPE_MS,
  );
  if (duplicate) return;
  items.push({
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    fingerprint,
    event: input.event,
    level,
    summary,
    context: (redactValue(input.context ?? {}) as Record<string, unknown>) ?? {},
    ...(input.bundle !== undefined ? { bundle: redactValue(input.bundle) } : {}),
    created_at: now,
  });
  saveSpool(prune(items));
  ensureBackgroundFlush();
  void flushDiagnostics();
}

let backgroundTimer: ReturnType<typeof setInterval> | null = null;

function ensureBackgroundFlush(): void {
  if (backgroundTimer != null || typeof window === 'undefined') return;
  backgroundTimer = setInterval(() => {
    void flushDiagnostics();
  }, BACKGROUND_FLUSH_MS);
}

/** 上行：成功剔除、失败退避；返回本次结果供日志。 */
export async function flushDiagnostics(
  force = false,
): Promise<{ sent: number; kept: number; error?: string }> {
  if (typeof localStorage === 'undefined') return { sent: 0, kept: 0 };
  const meta = loadMeta();
  const now = Date.now();
  if (!force && now < meta.nextAt) {
    return { sent: 0, kept: loadSpool().length };
  }
  const items = loadSpool();
  if (items.length === 0) return { sent: 0, kept: 0 };

  const batch = items.slice(0, MAX_BATCH);
  const payload: DiagnosticReportItem[] = batch.map((item) => ({
    fingerprint: item.fingerprint,
    event: item.event,
    level: item.level,
    summary: item.summary,
    app_version: DESKTOP_APP_VERSION,
    platform: 'windows',
    context: {
      ...item.context,
      app_version: DESKTOP_APP_VERSION,
      platform: 'windows',
    },
    ...(item.bundle !== undefined ? { bundle: item.bundle } : {}),
  }));

  try {
    await submitDiagnosticBatch(payload);
    const sentIds = new Set(batch.map((item) => item.id));
    saveSpool(items.filter((item) => !sentIds.has(item.id)));
    saveMeta({ failures: 0, nextAt: 0 });
    return { sent: batch.length, kept: items.length - batch.length };
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status ?? 0;
    const message = error instanceof Error ? error.message : String(error);
    if (status === 400 || status === 413) {
      // 数据非法/过大：丢弃该批（保留其余），避免死循环重试。
      const dropIds = new Set(batch.map((item) => item.id));
      saveSpool(items.filter((item) => !dropIds.has(item.id)));
      saveMeta({ failures: 0, nextAt: 0, lastError: `dropped(${status})` });
      return { sent: 0, kept: items.length - batch.length, error: `dropped(${status})` };
    }
    const failures = meta.failures + 1;
    // 401/403 = 登录态/资格问题：长退避，等用户重新登录后后台重试。
    const backoffMs =
      status === 401 || status === 403
        ? MAX_BACKOFF_MS
        : Math.min(30_000 * 2 ** Math.min(failures, 10), MAX_BACKOFF_MS);
    saveMeta({ failures, nextAt: Date.now() + backoffMs, lastError: message });
    return { sent: 0, kept: items.length, error: message };
  }
}

/** 诊断面：spool 当前条数（设置页/报错弹窗展示用）。 */
export function diagnosticSpoolSize(): number {
  return loadSpool().length;
}
