/**
 * 横滑条自动轮播的纯计算（与 DOM / React 解耦，可单测；L2-004）。
 *
 * 消费方：useAutoScrollStrip（首页文章条 / 旧文章轮播共用）。
 */

/** 下一张卡索引（末尾回卷到 0；入参越界/负数也归一到合法区间） */
export function nextStripIndex(current: number, itemCount: number): number {
  if (itemCount <= 0) return 0;
  const normalized = ((current % itemCount) + itemCount) % itemCount;
  return (normalized + 1) % itemCount;
}

/**
 * 距可视起点（条带左边缘）最近的卡片索引。
 *
 * @param offsets 各卡左边缘相对条带左边缘的像素距离（0 = 正好贴齐可视起点）
 */
export function nearestStripIndex(offsets: number[]): number {
  if (offsets.length === 0) return 0;
  let best = 0;
  let bestAbs = Math.abs(offsets[0]);
  for (let i = 1; i < offsets.length; i += 1) {
    const abs = Math.abs(offsets[i]);
    // 0.5px 容差：亚像素抖动不改变「当前卡」判定（对齐视觉上贴齐的那张）
    if (abs < bestAbs - 0.5) {
      best = i;
      bestAbs = abs;
    }
  }
  return best;
}
