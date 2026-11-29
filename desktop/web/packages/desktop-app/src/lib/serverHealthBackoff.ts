/**
 * 服务端健康检查的调度策略（纯函数，2026-10-28）。
 *
 * 为什么单独成叶子模块：退避表与抖动边界是「用户可感知的重试节奏」的唯一口径，
 * 抽出来才能脱离 axios/Tauri 单测（`smoke_server_health.ts`），也避免调度策略
 * 散落在 `serverHealth` 的定时器代码里。
 *
 * 口径：
 * - 在线：稳定心跳 60s（不抖动，避免把常态心跳也打散）；
 * - 失败：5s → 10s → 20s → 30s → 60s 封顶（首次失败 5s，后续按连续失败次数递增）；
 * - 抖动：失败重试在基值上 ±20%，并夹在 [1s, 60s]（封顶不被抖动突破）；
 * - 成功一次即由调用方把连续失败计数复位。
 *
 * ✅ 无 IO / 无平台依赖，可脱离浏览器单测（L2-004）
 */

/** 在线状态下的稳定心跳间隔。 */
export const HEALTHY_INTERVAL_MS = 60_000;

/** 连续失败时的退避表（第 1 次失败 ~ 第 5 次及以后）。 */
export const RETRY_BACKOFF_MS = [5_000, 10_000, 20_000, 30_000, 60_000] as const;

/** 失败重试的抖动比例（±20%）。 */
export const RETRY_JITTER_RATIO = 0.2;

/** 单次探测结果（online/offline；unknown/checking 不参与调度）。 */
export type HealthProbeOutcome = 'online' | 'offline';

/**
 * 第 N 次连续失败对应的基值（N 从 1 开始；0/负数按首次失败处理）。
 * 超过退避表长度后恒为封顶值。
 */
export function retryDelayForFailure(consecutiveFailures: number): number {
  const index = Math.max(0, Math.min(consecutiveFailures - 1, RETRY_BACKOFF_MS.length - 1));
  return RETRY_BACKOFF_MS[index];
}

/** 探测完成后的下一次调度基值：在线 = 60s 心跳；失败 = 退避表。 */
export function nextCheckDelayMs(
  outcome: HealthProbeOutcome,
  consecutiveFailures: number,
): number {
  return outcome === 'online' ? HEALTHY_INTERVAL_MS : retryDelayForFailure(consecutiveFailures);
}

/**
 * 给失败重试基值加 ±20% 抖动，并夹到 [1s, 60s]。
 *
 * `random` 可注入（默认 Math.random），便于单测覆盖边界；封顶值只向下抖动，
 * 保证「60s 封顶」不被突破。
 */
export function applyRetryJitter(delayMs: number, random: () => number = Math.random): number {
  const factor = 1 + (random() * 2 - 1) * RETRY_JITTER_RATIO;
  const jittered = Math.round(delayMs * factor);
  return Math.max(1_000, Math.min(HEALTHY_INTERVAL_MS, jittered));
}
