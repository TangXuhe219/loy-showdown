/**
 * 种子数据延迟预热（ADR-425 D2）
 *
 * 旧行为（至 2026-11-28）：`App.tsx` 挂载后 **300ms** 无条件 `preloadAll()`，
 * 一次性拉 pets.json（6.8MB 裸 / 415KB gzip）+ skills 等 8 个文件（≈0.5MB gzip）。
 * 这段下载与用户真正点击的页面 chunk 抢同一条带宽——用户侧表现就是
 * 「点了工具半天进不去」，弱网下整体「十几秒进不去」（ADR-425 §1.2/§1.3）。
 *
 * 现行为：与 wasm 预热共用 `utils/idleTask.ts` 口径——
 * `window.load` → 再等 `SEED_WARMUP_DELAY_MS` → 主线程空闲 → 才发起；
 * 连接拮据（`saveData` / 2G / 3G）直接不预热。
 *
 * 与 wasm 的差别：**不加 `afterFirstInteraction` 闸**。种子只有 ≈0.5MB gzip，
 * 且绝大多数工具页（图鉴 / 速度线 / 伤害计算 / 羁绊排行）的第一屏就靠它；
 * 让它稳定在首访 8s 后到位，比「等用户点了才开始下」体验更好。
 * 需要数据的页面本身仍走按需路径（`seedDataSource` 有 in-flight 去重，
 * 预加载与页面并发只会发一次请求，见 `seedDataSource.ts:23-26`）。
 *
 * ✅ 符合 L1-009（不在渲染入口触发大对象加载）、L1-016（预热时机单点收敛）、
 *    ADR-425 D2（按需优先、预热让路）
 */
import { seedDataSource } from '../data/seedDataSource';
import { readConnectionHint, scheduleIdleTask, shouldWarmOnConnection } from '../utils/idleTask';

/** 首屏之后延迟多久开始预热（与 wasm 的 6s 错开，避免两波同时起） */
export const SEED_WARMUP_DELAY_MS = 8000;

/**
 * 排一次种子预热；返回清理函数（调用方在 effect cleanup 里执行）。
 * 幂等：`preloadAll` 底层的 `loadJson` 有 Promise 级缓存 + 在途去重。
 */
export function scheduleSeedWarmup(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  if (!shouldWarmOnConnection(readConnectionHint())) return () => undefined;

  return scheduleIdleTask(
    () => {
      void seedDataSource.preloadAll().catch(() => {
        // 预加载失败不阻塞（页面各自加载时会重试并展示错误）
      });
    },
    { delayMs: SEED_WARMUP_DELAY_MS },
  );
}
