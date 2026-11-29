/**
 * 多帧一致性投票器（W51/9A-1，对齐 Android SceneVoter.kt:27-73 语义移植）。
 *
 * 背景：单帧 OCR / 场景识别存在抖动——一次误判会瞬间改变 sceneType，
 * 自动记录若每帧都驱动状态机，浮窗会乱跳、对局数据会被误记。
 *
 * 算法（滑动窗口多数投票，window=5 / threshold=3）：
 * - 保留最近 windowSize 帧的识别值（FIFO）；
 * - 取出现次数最多的值作为候选；当候选出现次数 ≥ threshold，
 *   且严格高于次高值（避免平票）时判定为稳定；
 * - 仅在稳定候选【发生改变】时向外输出一次（record 返回非 null），
 *   避免同一稳定场景每帧重复触发状态机。
 *
 * 纯逻辑零依赖（无 Tauri/UI），可 node 冒烟（smoke_9a.ts）。
 */

/** 滑动窗口帧数（越大越稳、对真实切换反应越慢；Android 默认 5）。 */
export const SCENE_VOTER_WINDOW = 5;

/** 判定稳定所需的最少票数（须 ≤ windowSize；Android 默认 3）。 */
export const SCENE_VOTER_THRESHOLD = 3;

export class SceneVoter<T> {
  private readonly windowSize: number = SCENE_VOTER_WINDOW;
  private readonly threshold: number = SCENE_VOTER_THRESHOLD;
  /** 最近 windowSize 帧的识别值（FIFO）。 */
  private window: T[] = [];
  /** 上一次对外输出的稳定值（用于检测「变化时才输出」；亦即 currentStable）。 */
  private lastEmitted: T | null = null;

  /** 当前稳定场景值（实时性 v2：场景内刷新路径的 sceneOverride 来源）。 */
  get currentStable(): T | null {
    return this.lastEmitted;
  }

  /**
   * 记录一帧识别值。
   *
   * 若该帧使某个值达成稳定多数，且该稳定值不同于上次输出，
   * 返回该稳定值（即一次「场景切换」事件）；否则返回 null。
   */
  record(value: T): T | null {
    this.window.push(value);
    while (this.window.length > this.windowSize) this.window.shift();

    const counts = new Map<T, number>();
    for (const v of this.window) counts.set(v, (counts.get(v) ?? 0) + 1);
    let top: { value: T; count: number } | null = null;
    for (const [value, count] of counts) {
      if (top === null || count > top.count) top = { value, count };
    }
    if (top === null) return null;
    let second: number | null = null;
    for (const [value, count] of counts) {
      if (value === top.value) continue;
      if (second === null || count > second) second = count;
    }

    const isStable = top.count >= this.threshold && (second === null || top.count > second);
    if (isStable && top.value !== this.lastEmitted) {
      this.lastEmitted = top.value;
      return top.value;
    }
    return null;
  }

  /** 清空投票窗口（新对局开始 / 手动复位）。 */
  reset(): void {
    this.window = [];
    this.lastEmitted = null;
  }

  /**
   * 只清投票窗口、**保留** [currentStable]（新对局边界专用，2026-09-18）。
   *
   * 新局边界（识别到首发页）需要丢掉上一局的票（防残留 `battle_*` 多数派污染本局），
   * 但**不能**顺带清 `lastEmitted`——清了就等于「本场景从未输出过」，驻留首发页时窗口重新
   * 累积到 threshold 会**再次**输出 `lineup_selection` ⇒ 首发面板每 3 轮重推一次
   * （用户实测「首发的窗口…然后又出现了2次」）。保留后，驻留期间 `top === lastEmitted`
   * 恒成立，不再重复输出；真跨局回到首发页（`lastEmitted === 'battle_result'`）时仍正常输出。
   */
  resetWindow(): void {
    this.window = [];
  }
}
