/**
 * 验证探针排水上传器（ADR-472 D3）。
 *
 * 一句话：把 Rust 侧 `verify_probes.jsonl` 队列里的事实经 `/diagnostics/reports`
 * 送到服务端；`tools/verify/probe_ingest.py` 在工具链侧单点判定回填验证队列。
 *
 * 语义与失败模型：
 * - `verify_probe_drain` **非破坏**：上传 2xx 后才 `verify_probe_ack` 删除；
 *   失败（未登录 401 / 断网 / kill switch 关）事实留在队列，下次定时重试。
 * - kill switch：`GET /api/config` 的 `feature_flags.verify_probes`（缺省 = 开）。
 *   关闭时事实留在本地队列不上传（Rust 侧照常落盘，代价可忽略）。
 * - fingerprint 按 `verify_probe:<probe_id>:<layer>` 聚合（服务端 5min 窗保计数，
 *   capture / panel 两侧不互混）。
 * - 本模块不做任何判定——判定单点在 probe_ingest（L1-019 / ADR-472 D3）。
 */
import { invoke } from '@tauri-apps/api/core';
import client from '@web/api/client';
import { submitDiagnosticBatch, type DiagnosticReportItem } from '@web/api/diagnostics';
// ADR-569 批2.5：battle_drift 事件按桶展开的逻辑在 battleDriftSummary（漂移域自有，
// 零静态依赖可单测）；本模块只保留排水管线与 ack 语义。
import {
  driftFactsToItems,
  DRIFT_PROBE_ID,
  type DriftFacts,
} from './battleDriftSummary';

/** Rust `ProbeEvent`（verify_probe_queue.rs）的 TS 视图。 */
interface VerifyProbeEvent {
  uid: string;
  probe_id: string;
  facts: Record<string, unknown>;
  at_ms: number;
}

/** 定时排水间隔（5min；队列空时 drain 是一次进程内读，代价可忽略）。 */
const DRAIN_INTERVAL_MS = 5 * 60 * 1000;

let inFlight = false;
let started = false;

/** kill switch：`verify_probes` 开关（读不到配置 = 放行，缺省开）。 */
async function probesEnabled(): Promise<boolean> {
  try {
    const { data } = await client.get<{ feature_flags?: Record<string, boolean> }>('/config');
    return data?.feature_flags?.verify_probes !== false;
  } catch {
    return true;
  }
}

/** 排水并上传一轮；任何失败静默（事实留在队列，下次重试）。 */
export async function drainVerifyProbesOnce(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const events = await invoke<VerifyProbeEvent[]>('verify_probe_drain');
    if (!events.length) return;
    if (!(await probesEnabled())) return;
    // ADR-569：battle_drift 事件按桶展开（一桶一条，指纹 = battle_drift:<桶哈希>）；
    // 其余探针保持「一事件一条」的原映射不变。
    type ProbeItem = DiagnosticReportItem;
    const items: ProbeItem[] = events.flatMap((e): ProbeItem[] => {
      if (e.probe_id === DRIFT_PROBE_ID) {
        return driftFactsToItems(e.facts as DriftFacts);
      }
      return [
        {
          // 指纹含 layer+kind：panel 各 kind 分开聚合，服务端 5min 窗合并不会互混丢事实
          // （capture 无 kind，用 layer 兜底）。
          fingerprint: `verify_probe:${e.probe_id}:${String(e.facts?.layer ?? 'na')}:${
            String(e.facts?.kind ?? '') || 'boundary'
          }`,
          event: 'verify_probe',
          level: 'info' as const,
          summary: `探针事实 ${e.probe_id}`,
          app_version: (import.meta.env?.VITE_APP_VERSION as string | undefined) ?? undefined,
          context: { probe_id: e.probe_id, uid: e.uid, at_ms: e.at_ms, ...e.facts },
        },
      ];
    });
    if (!items.length) {
      // battle_drift 事件但摘要无桶（空局/异常）——仍 ack 丢弃，防队列堆积。
      await invoke('verify_probe_ack', { uids: events.map((e) => e.uid) });
      return;
    }
    await submitDiagnosticBatch(items);
    await invoke('verify_probe_ack', { uids: events.map((e) => e.uid) });
  } catch {
    /* 未登录 / 断网 / 服务端异常：保留队列下次重试（与 globalErrorReport 同口径） */
  } finally {
    inFlight = false;
  }
}

/** 启动器（幂等）：立即排水一轮 + 定时。挂在桌面 App 启动 useEffect。 */
export function startVerifyProbeUploader(): void {
  if (started) return;
  started = true;
  void drainVerifyProbesOnce();
  setInterval(() => {
    void drainVerifyProbesOnce();
  }, DRAIN_INTERVAL_MS);
}
