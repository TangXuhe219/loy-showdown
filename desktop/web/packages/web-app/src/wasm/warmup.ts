/**
 * damage-core WASM 延迟预热（ADR-215 D1 · 2026-11-28 改由统一调度器执行，ADR-425 D2）
 *
 * 背景：`AppLayout` 挂载即 `initWasm()` 会在首帧后立刻拉 19.7MB 产物
 * （gzip 3.63MB），与首屏路由 chunk、种子预热、SW 安装抢同一条带宽——
 * 用户首访第一次点 tab 时，页面 chunk 还在队列里排队（实测见 ADR-215 §1）。
 *
 * 本模块把预热挪出首屏竞争窗口，口径见 `utils/idleTask.ts`：
 * `window.load` → 再等 `WASM_WARMUP_DELAY_MS` → 主线程空闲才真正发起；
 * 连接拮据（省流量 / 2G / 3G）直接不预热。
 *
 * **2026-11-28 追加**（ADR-425 D2，用户实测「十几秒进不去」）：再加一道
 * `afterFirstInteraction` 闸——用户第一次按下指针/按键之前绝不发起。理由：
 * 3.63MB 的 wasm 在 1Mbps 级网络要占 30s，即便延迟到 6s 开拉，仍会与用户
 * 第 10~20 秒的点击抢带宽。让按需页面自己触发（伤害计算器 / PVE 工作台 /
 * 速度排行）本来就是既有效路径。
 *
 * 为什么不彻底删掉预热：见 ADR-215 §2 D1「为什么不干脆删掉预热」——部分消费方
 * 只做同步读、不会因就绪自动重算，永久停留在 TS 拷贝会引入口径漂移（L1-019）。
 *
 * ✅ 符合 L1-009（不在渲染入口触发大对象加载）、L1-016（预热时机单点收敛）、
 *    L1-019（连接拮据显式跳过）
 */
import { initWasm, isWasmReady } from './damageCore';
import {
  readConnectionHint,
  scheduleIdleTask,
  shouldWarmOnConnection,
  type NetworkHint,
} from '../utils/idleTask';

export type { NetworkHint };

/** 首屏之后延迟多久开始预热（给路由 chunk / 首屏数据留出窗口） */
export const WASM_WARMUP_DELAY_MS = 6000;

/**
 * 纯判定：当前连接是否值得预热（保留旧导出名，单测 `wasm-load-budget.test.ts` 直接引用）。
 * 实现已收敛到 `utils/idleTask.ts` 的 `shouldWarmOnConnection`（单点）。
 */
export function shouldWarmWasm(net: NetworkHint | null | undefined): boolean {
  return shouldWarmOnConnection(net);
}

/**
 * 排一次延迟预热；返回清理函数（调用方在 effect cleanup 里执行）。
 * 幂等：`initWasm` 自身单飞，重复调度最多只多一次 no-op 调用。
 */
export function scheduleWasmWarmup(): () => void {
  if (typeof window === 'undefined' || isWasmReady()) return () => undefined;
  if (!shouldWarmWasm(readConnectionHint())) return () => undefined;

  return scheduleIdleTask(() => void initWasm(), {
    delayMs: WASM_WARMUP_DELAY_MS,
    afterFirstInteraction: true,
  });
}
