/**
 * 自动诊断批量上报 API（ADR-199 §4）。
 *
 * 端点：`POST /diagnostics/reports`（JWT + Beta 闸；批量 ≤50；单条 bundle ≤256KB）。
 * 与 `/feedback`（assistant_report 手动快照）的区别：本端点按 fingerprint 窗口聚合、
 * 有账号/版本/解析器 rev 与处理状态，是管理端「诊断汇总」页的数据源。
 *
 * 隐私：调用方必须已脱敏（令牌/账号类键掩码）；本模块不二次处理。
 */
import client from './client';

/** 单条诊断上报（字段与服务端 `routes::diagnostics::submit_batch` 同义）。 */
export interface DiagnosticReportItem {
  /** 聚合签名：`event|归一化摘要|parser_rev|app_version`。 */
  fingerprint: string;
  event: string;
  level: 'info' | 'warning' | 'error';
  summary: string;
  app_version?: string;
  platform?: string;
  engine_rev?: string;
  data_rev?: string;
  parser_rev?: string;
  /** 归一化上下文（对象；**不含**原始帧/令牌）。 */
  context?: Record<string, unknown>;
  /** 可选证据包（对象；≤256KB）。 */
  bundle?: unknown;
}

/** 批量上报结果（服务端 202）。 */
export interface DiagnosticReportResult {
  accepted: number;
  aggregated: number;
  skipped: number;
}

/** 批量上报诊断（失败抛错，调用方保留 spool 并退避重试）。 */
export async function submitDiagnosticBatch(
  items: DiagnosticReportItem[],
): Promise<DiagnosticReportResult> {
  const { data } = await client.post<DiagnosticReportResult>('/diagnostics/reports', items);
  return data;
}
