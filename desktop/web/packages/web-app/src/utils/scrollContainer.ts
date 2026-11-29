/**
 * 壳层滚动容器定位（L2-011 提取：`SpeedRankingPage` 与羁绊排行共用一份）。
 *
 * 背景：Web 的 `AppLayout` 与桌面壳层都用 `<main overflow-y:auto>` 当滚动容器，页面自身不滚动。
 * 需要「返回时还原滚动位」的页面必须先找到**实际在滚动**的那一层。
 *
 * 口径：从起点向上找第一个 `overflow-y: auto|scroll` 且内容超出一屏的元素；
 * 找不到（内容不足一屏）回落 `document.scrollingElement`（写 0 也无副作用）。
 */
export function findScrollContainer(start: HTMLElement | null): HTMLElement | null {
  let el: HTMLElement | null = start?.parentElement ?? null;
  while (el) {
    const overflowY = window.getComputedStyle(el).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
      return el;
    }
    el = el.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}
