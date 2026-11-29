/**
 * 开发者模式连点解锁判定（纯函数，无 UI 依赖，可单测）
 *
 * 实际行为（2026-11-23 用户口径，落在 About 页）：
 * - 触发区 = 「App 版本」行 + 「数据包版本」行两块，点任一块都累计次数；
 * - 解锁序列 = **3 秒滚动窗口内连点 7 次**：只保留 [now-windowMs, now] 内的点击，
 *   窗口外的旧点击自动作废（计数从头来，无「慢慢点也能攒满」路径）；
 * - 计数达到 4 次起返回「再点 N 下」提示（hintRemaining），文案与渲染由调用方负责；
 * - 达成 7 次时 unlocked=true、提示清空；持久化与显隐由调用方负责
 *   （AboutPage 存 localStorage `loy.about.devUnlocked`，永久生效、重启不丢）。
 *
 * 参照原生 AboutScreen 的连点入口，但参数**有意偏离**（2026-11-23 拍板）：
 * 原生为「7 次累计、无超时清零」，本实现改 3 秒滚动窗口；两块都算触发区。
 */

/** 解锁所需连点次数 */
export const DEV_UNLOCK_TAP_COUNT = 7;
/** 连点时间窗（毫秒）：窗口内的点击才累计 */
export const DEV_UNLOCK_WINDOW_MS = 3000;
/** 从第几次点击开始给「再点 N 下」提示 */
export const DEV_UNLOCK_HINT_FROM = 4;

export interface DevTapOptions {
  /** 覆盖默认次数（单测用） */
  count?: number;
  /** 覆盖默认时间窗（单测用） */
  windowMs?: number;
  /** 覆盖默认提示起始次数（单测用） */
  hintFrom?: number;
}

export interface DevTapState {
  /** 窗口内有效点击时间戳（升序，调用方据此续算下一次） */
  taps: number[];
  /** 是否达成解锁序列 */
  unlocked: boolean;
  /** 「再点 N 下」提示的剩余次数；null = 不显示提示（未到起始次数或已解锁） */
  hintRemaining: number | null;
}

/**
 * 评估一次点击后的连点状态。
 *
 * @param tapTimes 截至本次点击（含）的点击时间戳序列（毫秒，任意顺序）
 * @param now 本次点击时刻（毫秒）
 */
export function evaluateDevTaps(
  tapTimes: readonly number[],
  now: number,
  opts: DevTapOptions = {},
): DevTapState {
  const count = opts.count ?? DEV_UNLOCK_TAP_COUNT;
  const windowMs = opts.windowMs ?? DEV_UNLOCK_WINDOW_MS;
  const hintFrom = opts.hintFrom ?? DEV_UNLOCK_HINT_FROM;
  // 滚动窗口过滤：窗外 / 未来时间戳一律作废
  const taps = tapTimes.filter((t) => t <= now && now - t <= windowMs).sort((a, b) => a - b);
  if (taps.length >= count) {
    return { taps, unlocked: true, hintRemaining: null };
  }
  const hintRemaining = taps.length >= hintFrom ? count - taps.length : null;
  return { taps, unlocked: false, hintRemaining };
}
