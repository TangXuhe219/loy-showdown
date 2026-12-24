/**
 * 对局决策数据自动上传 API（2026-12-25 · B 轨产品化数据回流）
 *
 * `POST /analytics/decision-traces`：登录 + 隐私政策 v2 同意 + 上传总开关（服务端兜底）；
 * 按 rows 内容 hash 幂等；允许晚到 overlay 以新批次追加；服务端落持久卷并可由 NAS 导出。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-013（网络 IO 收口 API 层）
 */
import client from './client';

export const DECISION_TRACE_UPLOAD_SCHEMA = 'decision_trace_upload/v1';

export interface DecisionTraceUploadResult {
  accepted: boolean;
  duplicate?: boolean;
  rows: number;
  sha256?: string;
  receivedAt?: string;
}

/** 上传一批决策样本/LLM 侧车原始行（≤120 行/3MB 由客户端扫描器限制；服务端 ≤500 行/4MB）。 */
export async function uploadDecisionTraces(rows: unknown[]): Promise<DecisionTraceUploadResult> {
  const { data } = await client.post(
    '/analytics/decision-traces',
    { schema: DECISION_TRACE_UPLOAD_SCHEMA, rows },
    { timeout: 60000 },
  );
  return data as DecisionTraceUploadResult;
}
