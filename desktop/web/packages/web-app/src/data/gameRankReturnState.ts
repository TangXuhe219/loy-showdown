/**
 * 羁绊排行「返回还原」快照（ADR-384，2026-11-22 用户反馈）。
 *
 * 场景：榜单页 → 点某族系进详情 → 点「返回榜单」后，**搜索词 / 排序方式 / 期次 / 滚动位置**
 * 全部丢失（页面卸载即重置），用户得重新找刚才那一行。
 *
 * 口径（对齐 `toolsSearchReturnState` / `speedLineReturnState`）：
 * - **内存级、一次性**：不写 localStorage/sessionStorage；整页刷新不还原（用户既有口径）。
 * - 只在「点击族系行跳转」时写入；榜单页挂载时 `peek` 取用、待数据渲染完再 `clear`（只还原一次）。
 * - 只存原始字段（字符串/数字），返回时按当前数据重新解析，不持有对象引用。
 *
 * ✅ 符合 L1-003（纯数据，无 UI 依赖）、L1-007（无样式/文案）
 */
import type { RankSortDir, RankSortKey } from './gameRankView';
import type { CompareMode, MomentumDir } from './gameRankDelta';

export interface GameRankReturnSnapshot {
  /** 搜索词（原样，含 `#编号` 形态） */
  term: string;
  /** 排序方式 */
  sortKey: RankSortKey;
  /** 排序方向（表头点击切换） */
  sortDir?: RankSortDir;
  /** 期次键（`YYYY-MM-DD`；空串 = 让页面按最新一期加载） */
  period: string;
  /** 壳层滚动容器（App 的 `<main>`）的 scrollTop；还原时夹取为非负数 */
  scrollTop: number;
  /** 视图（ADR-395）：族系榜 / 飙升榜 / 玩家榜 */
  tab?: 'families' | 'momentum' | 'players';
  /** 对比窗口（ADR-395） */
  compare?: CompareMode;
  /** 飙升榜方向（ADR-395） */
  momentumDir?: MomentumDir;
}

let pending: GameRankReturnSnapshot | null = null;

/** 跳转前写入（后写覆盖先写；scrollTop 夹取非负整数）。 */
export function saveGameRankReturnSnapshot(snapshot: GameRankReturnSnapshot): void {
  pending = {
    term: snapshot.term ?? '',
    sortKey: snapshot.sortKey,
    sortDir: snapshot.sortDir ?? 'desc',
    period: snapshot.period ?? '',
    scrollTop: Math.max(0, Math.floor(snapshot.scrollTop) || 0),
    tab: snapshot.tab ?? 'families',
    compare: snapshot.compare ?? 'prev',
    momentumDir: snapshot.momentumDir ?? 'up',
  };
}

/** 读出待还原快照（不消费；StrictMode 下可能读两遍）。 */
export function peekGameRankReturnSnapshot(): GameRankReturnSnapshot | null {
  return pending;
}

/** 消费掉快照（页面把状态/滚动位写回后调用，保证只还原一次）。 */
export function clearGameRankReturnSnapshot(): void {
  pending = null;
}
