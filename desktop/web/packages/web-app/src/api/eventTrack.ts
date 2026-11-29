/**
 * 运营埋点上报 API（ADR-048 §四 4.1，波次 2 W-1）
 *
 * `POST /update-events/batch` — 统一客户端事件流（匿名；幂等去重）。
 * 请求体由 `data/eventQueueStore.ts::buildBatchBody` 组装（契约单点在彼处）。
 *
 * 鉴权：**不强制**——服务端为 public 段 + `OptionalAuthUser`，带 token 时以 token 判定
 * `account_id`。故此处仍走 `client`（有 token 会自动带上，401 由 client 拦截器刷新），
 * 但**不因未登录而跳过上报**（与对局上传链路的差异点：那条链必须登录才能归户）。
 *
 * 错误三分法由调用方 `service/eventTracker.ts` 消费（classifyTrackError）：
 * - 网络/5xx/超时 → 保留队列退避重试
 * - 400（超限/参数非法）/ 403 → 丢弃该批
 *
 * ✅ 符合 L1-002（API 层收口）、L1-013（网络 IO 收敛 API 层）
 */
import client from './client';
import type { TrackBatchBody } from '../data/eventQueueStore';

/** 响应（服务端 update_events.rs::submit_batch） */
export interface TrackBatchResponse {
  received: number;
  inserted: number;
  deduplicated: number;
  /** 事件名格式非法而被拒的条数（增量字段） */
  rejected: number;
}

/** 上报一批事件（超时 30s，与 stats 上传同档；埋点批次远小于 turns） */
export async function uploadEvents(body: TrackBatchBody): Promise<TrackBatchResponse> {
  const { data } = await client.post('/update-events/batch', body, { timeout: 30000 });
  return data as TrackBatchResponse;
}
