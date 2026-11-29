/**
 * 空闲后台任务的统一调度器（ADR-425 D2）
 *
 * 背景：首访窗口里任何「后台预热」都会和用户真正点击的页面 chunk / 数据抢同一条带宽。
 * ADR-215 D1 已把 wasm 预热挪到「load + 6s + 空闲」，2026-11-28 复查发现同一模式还有
 * 第二处（种子数据 300ms 无条件预热）且两者会在同一时刻叠加，故把调度逻辑抽成单点，
 * 让 wasm / 种子 / 后续新增预热共用一套口径（L1-016：隔离变化点）。
 *
 * 统一口径（四条同时满足才真正发起）：
 * 1. `window.load` 之后（首屏资源优先）；
 * 2. 再等 `delayMs`；
 * 3. 连接拮据（`saveData` 或 effectiveType ∈ slow-2g/2g/3g）**直接不预热**；
 * 4. 主线程空闲（`requestIdleCallback`，带超时兜底）；
 *    可选 `afterFirstInteraction`：还要求用户已经动过页面（保证「没有任何交互之前」
 *    绝不被大下载占据——用于 3.6MB 的 wasm）。
 *
 * 需要真值的页面本来就走按需加载（各页自己 `initWasm()` / `loadPets()`），
 * 预热只是锦上添花，失败/跳过不影响功能。
 *
 * ✅ 符合 L1-009（不在渲染入口触发大对象加载）、L1-016（预热时机单点收敛）、
 *    L1-019（连接拮据时显式跳过而非静默变慢）
 */

/** `navigator.connection` 的最小可用形状（Network Information API 非标准，按可选读） */
export interface NetworkHint {
  saveData?: boolean;
  effectiveType?: string;
}

/** 视为「拮据」的有效连接类型（不预热，按需再说） */
export const SLOW_EFFECTIVE_TYPES = new Set(['slow-2g', '2g', '3g']);

/**
 * 纯判定：当前连接是否值得预热（可单测，不读全局）。
 * 无法判定（浏览器不支持该 API）→ 按「可以预热」处理，与旧行为一致。
 */
export function shouldWarmOnConnection(net: NetworkHint | null | undefined): boolean {
  if (!net) return true;
  if (net.saveData === true) return false;
  return !SLOW_EFFECTIVE_TYPES.has((net.effectiveType ?? '').toLowerCase());
}

/** 读当前连接提示（不支持时返回 null） */
export function readConnectionHint(): NetworkHint | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { connection?: NetworkHint }).connection ?? null;
}

type RequestIdleCallback = (cb: () => void, opts?: { timeout?: number }) => number;

export interface IdleTaskOptions {
  /** load 之后再等多久才发起 */
  delayMs: number;
  /** requestIdleCallback 的超时兜底（长时间无空闲也要排上） */
  idleTimeoutMs?: number;
  /**
   * 是否要求「用户已经交互过」才预热。
   * true = 在用户第一次按下指针/按键之前绝不发起（把首屏窗口完全留给按需加载）。
   */
  afterFirstInteraction?: boolean;
}

/** 首次交互事件（覆盖鼠标 / 触摸 / 键盘；capture 保证不会被页面 stopPropagation 吞掉） */
const FIRST_INTERACTION_EVENTS: readonly string[] = ['pointerdown', 'touchstart', 'keydown'];

/**
 * 排一次空闲后台任务；返回清理函数（调用方在 effect cleanup 里执行）。
 * 幂等由调用方的任务自身保证（如 `initWasm` 单飞、`preloadAll` 有 in-flight 去重）。
 */
export function scheduleIdleTask(task: () => void, options: IdleTaskOptions): () => void {
  const { delayMs, idleTimeoutMs = 5000, afterFirstInteraction = false } = options;
  if (typeof window === 'undefined') return () => undefined;

  let cancelled = false;
  let delayTimer = 0;
  let interacted = false;
  let loadBound = false;

  const runWhenIdle = () => {
    if (cancelled) return;
    const requestIdle = (window as Window & { requestIdleCallback?: RequestIdleCallback })
      .requestIdleCallback;
    if (requestIdle) {
      requestIdle(
        () => {
          if (!cancelled) task();
        },
        { timeout: idleTimeoutMs },
      );
    } else {
      // Safari 等无 requestIdleCallback：退化为固定等待
      window.setTimeout(() => {
        if (!cancelled) task();
      }, idleTimeoutMs);
    }
  };

  /** 交互要求已满足（或本就不要求）→ 交给 idle */
  const maybeRun = () => {
    if (cancelled) return;
    if (afterFirstInteraction && !interacted) return;
    runWhenIdle();
  };

  const onFirstInteraction = () => {
    interacted = true;
    for (const ev of FIRST_INTERACTION_EVENTS) {
      window.removeEventListener(ev, onFirstInteraction, true);
    }
    maybeRun();
  };

  const startDelay = () => {
    delayTimer = window.setTimeout(maybeRun, delayMs);
  };

  if (afterFirstInteraction) {
    // 注意：即使已经交互过，也仍要等完 delayMs（delay 与交互是两个独立闸门）
    for (const ev of FIRST_INTERACTION_EVENTS) {
      window.addEventListener(ev, onFirstInteraction, { capture: true, passive: true });
    }
  }

  const onLoad = () => {
    loadBound = true;
    startDelay();
  };

  if (document.readyState === 'complete') startDelay();
  else {
    loadBound = true;
    window.addEventListener('load', onLoad, { once: true });
  }

  return () => {
    cancelled = true;
    window.clearTimeout(delayTimer);
    if (loadBound) window.removeEventListener('load', onLoad);
    for (const ev of FIRST_INTERACTION_EVENTS) {
      window.removeEventListener(ev, onFirstInteraction, true);
    }
  };
}
