/**
 * 服务端健康检查退避策略冒烟（纯函数，node 原生直跑）。
 *
 * 运行：node smoke_server_health.ts（Node ≥24 原生 TS 剥离）
 * 覆盖：失败序列 5/10/20/30/60 封顶、在线心跳 60、抖动边界 ±20% 且不突破 60s。
 */
import {
  HEALTHY_INTERVAL_MS,
  RETRY_BACKOFF_MS,
  applyRetryJitter,
  nextCheckDelayMs,
  retryDelayForFailure,
} from './src/lib/serverHealthBackoff.ts';

let pass = 0;
let fail = 0;

function assert(cond: boolean, label: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${label}`);
  } else {
    fail += 1;
    console.error(`  FAIL ${label}`);
  }
}

console.log('server health backoff:');
assert(RETRY_BACKOFF_MS.join(',') === '5000,10000,20000,30000,60000', '退避表 = 5/10/20/30/60s');
assert(retryDelayForFailure(0) === 5_000, '0 次失败按首次失败处理（5s）');
assert(retryDelayForFailure(1) === 5_000, '第 1 次失败 → 5s');
assert(retryDelayForFailure(2) === 10_000, '第 2 次失败 → 10s');
assert(retryDelayForFailure(3) === 20_000, '第 3 次失败 → 20s');
assert(retryDelayForFailure(4) === 30_000, '第 4 次失败 → 30s');
assert(retryDelayForFailure(5) === 60_000, '第 5 次失败 → 60s');
assert(retryDelayForFailure(99) === 60_000, '超过退避表恒为 60s 封顶');

assert(nextCheckDelayMs('online', 3) === 60_000, '在线始终 60s 心跳（忽略历史失败数）');
assert(nextCheckDelayMs('offline', 1) === 5_000, '失败调度走退避表（第 1 次 5s）');
assert(nextCheckDelayMs('offline', 4) === 30_000, '失败调度走退避表（第 4 次 30s）');

assert(applyRetryJitter(5_000, () => 0) === 4_000, '5s 下界抖动 → 4s');
assert(applyRetryJitter(5_000, () => 0.5) === 5_000, '5s 中值抖动 → 5s');
assert(applyRetryJitter(5_000, () => 1) === 6_000, '5s 上界抖动 → 6s');
assert(applyRetryJitter(30_000, () => 1) === 36_000, '30s 上界抖动 → 36s');
assert(applyRetryJitter(60_000, () => 0) === 48_000, '60s 下界抖动 → 48s');
assert(applyRetryJitter(60_000, () => 1) === 60_000, '60s 上界抖动被夹到 60s 封顶');
assert(applyRetryJitter(1_000, () => 0) === 1_000, '小于 1s 的基值夹到 1s 下界');

assert(HEALTHY_INTERVAL_MS === 60_000, '在线心跳常量 = 60s');

console.log(`\nsmoke_server_health: ${pass} passed${fail ? `, ${fail} FAILED` : ''}`);
if (fail > 0) process.exitCode = 1;
