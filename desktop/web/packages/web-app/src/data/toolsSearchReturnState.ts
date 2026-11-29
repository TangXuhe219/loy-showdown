/**
 * 工具 Hub 搜索页「返回还原」快照（ADR-382，2026-11-22 用户拍板）。
 *
 * 背景：工具页搜索 → 点结果卡进精灵 / 特性 / 技能详情 → 路由离开即卸载 `ToolsHubPage`，
 * 返回时条件与滚动位全丢（与当年 `SpeedRankingPage` 同病）。本模块保存**离开前的最后一次
 * 页面态**，供返回挂载时一次性还原。
 *
 * 关键口径（对齐 `speedLineReturnState`）：
 * - **内存级、一次性**：不写 `localStorage` / `sessionStorage`；刷新页面不还原（用户已确认）。
 * - **只存 id / 字符串**：技能记 `skillId`，特性记名字；返回时按当前目录解析，
 *   数据包热更后不持有过期对象。
 * - 快照只由页面在「点击结果卡跳转」时写入；页面挂载时 `peek` 取用并 `clear`。
 *
 * ✅ 符合 L1-003（纯数据，无 UI 依赖）、L1-007（无样式/文案）
 */

/** 工具搜索页页面态快照 */
export interface ToolsSearchReturnSnapshot {
  /** 已添加的搜索条件词（顺序 = 用户添加顺序） */
  terms: string[];
  /** 已选技能维度（技能 id，顺序 = 添加顺序） */
  skillIds: number[];
  /** 已选特性维度（null = 未选） */
  traitName: string | null;
  /** 是否处于「放宽为任一命中」并集模式 */
  loose: boolean;
  /** 壳层滚动容器（App 的 `<main>`）的 scrollTop；还原时夹取为非负数 */
  scrollTop: number;
}

/** 待还原快照（模块级单槽：同一时刻只可能有「最近一次跳转」的那份） */
let pending: ToolsSearchReturnSnapshot | null = null;

/** 跳转前写入快照（后写覆盖先写） */
export function saveToolsSearchReturnSnapshot(snapshot: ToolsSearchReturnSnapshot): void {
  pending = {
    terms: [...snapshot.terms],
    skillIds: [...snapshot.skillIds],
    traitName: snapshot.traitName,
    loose: !!snapshot.loose,
    scrollTop: Math.max(0, Math.floor(snapshot.scrollTop) || 0),
  };
}

/** 读取待还原快照（不消费；挂载期可能渲染两次，消费留给 `clear`） */
export function peekToolsSearchReturnSnapshot(): ToolsSearchReturnSnapshot | null {
  return pending ? { ...pending, terms: [...pending.terms], skillIds: [...pending.skillIds] } : null;
}

/** 消费快照（还原完成后调用，避免二次挂载重复还原） */
export function clearToolsSearchReturnSnapshot(): void {
  pending = null;
}
