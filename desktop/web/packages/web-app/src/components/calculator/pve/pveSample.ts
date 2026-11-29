/**
 * PVE 样本采集（ADR-311 · 2026-11-07）：**落本地队列 + 隐私同意后上报**。
 *
 * 纯组装在 `pveSamplePayload.ts`（零副作用、可单测）；本模块只负责有副作用的两步。
 *
 * ## 为什么计算器要兼做采集
 *
 * 壳子公式的标定瓶颈不是公式，是**采集字段缺失**（ADR-310 §5：这批 10 行样本只记了
 * 3 维个体、效果骰只记名字没记数值，导致 K 的绝对标定与「我方防御个体未知」无法分离）。
 * 把采集点绑在用户的主操作「推算」上，用户越用数据越多，且不会出现中间态。
 *
 * ## 三条硬规则（ADR-311）
 *
 * 1. **触发点唯一 = 点「推算」**（结果区在点之前是空态，用户不会看到实时答案）。
 * 2. **本地必存**：先写 localStorage 队列，再按隐私同意决定是否上传；失败/未同意都不丢。
 * 3. **只采实测值**：引擎预测的每回合伤害既不写入样本、也不显示给用户；
 *    真值标签只记录、**绝不回灌推断**（用户 2026-11-07 确认口径）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）、L2-016（TS 侧封装）
 */

import client from '../../../api/client';
import { safeStorage } from '../../../utils/safeStorage';
import {
  buildPveSamplePayload,
  type PveSampleArgs,
  type PveSamplePayload,
} from './pveSamplePayload';

export {
  buildPveSamplePayload,
  KNOWN_GAPS,
  PVE_SAMPLE_SCHEMA,
} from './pveSamplePayload';
export type {
  PveSampleArgs,
  PveSampleLabel,
  PveSamplePayload,
} from './pveSamplePayload';

const QUEUE_KEY = 'loy_web_pve_sample_queue';
/** 本地队列上限（超出丢最旧；与埋点队列同档思路） */
const MAX_QUEUE = 200;

interface QueueEntry {
  payload: PveSamplePayload;
  /** 是否已成功上报（本地保留以便自查，不等于服务端已入库） */
  uploaded: boolean;
}

function readQueue(): QueueEntry[] {
  try {
    const raw = safeStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as QueueEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(entries: QueueEntry[]): void {
  try {
    // 超限丢最旧（保留最近样本）
    const trimmed = entries.slice(-MAX_QUEUE);
    safeStorage.setItem(QUEUE_KEY, JSON.stringify(trimmed));
  } catch {
    // 存储满/隐私模式：静默放弃本地副本，不影响推算结果
  }
}

/** 供调试与设置页自查：读取本地已采样本（含未上传）。 */
export function readLocalPveSamples(): QueueEntry[] {
  return readQueue();
}

/** 清空本地样本（用户主动撤回时调用）。 */
export function clearLocalPveSamples(): void {
  writeQueue([]);
}

/** 记录一次推算样本：先本地必存，再隐私同意则尝试上传。 */
export function recordPveSample(args: PveSampleArgs): void {
  const payload = buildPveSamplePayload(args);
  // 1) 本地必存（同一 payload 重复点不重复入队）
  const queue = readQueue();
  if (!queue.some((e) => e.payload.sample_uid === payload.sample_uid)) {
    writeQueue([...queue, { payload, uploaded: false }]);
  }

  // 2) 隐私同意后才上传（服务端另有 403 兜底）
  void uploadPendingPveSamples();
}

/** 上报队列中未上传的样本（4xx 丢弃、网络/5xx 保留待下次）。 */
export async function uploadPendingPveSamples(): Promise<void> {
  const { usePrivacyConsentStore } = await import('../../../stores/privacyConsentStore');
  if (!usePrivacyConsentStore.getState().consented) return;

  const queue = readQueue();
  const pending = queue.filter((e) => !e.uploaded);
  if (pending.length === 0) return;

  try {
    await client.post(
      '/samples/damage-observations',
      { samples: pending.map((e) => e.payload) },
      { timeout: 30000 },
    );
    const done = new Set(pending.map((e) => e.payload.sample_uid));
    writeQueue(queue.map((e) => (done.has(e.payload.sample_uid) ? { ...e, uploaded: true } : e)));
  } catch {
    // 保留待重试；不打断用户
  }
}
