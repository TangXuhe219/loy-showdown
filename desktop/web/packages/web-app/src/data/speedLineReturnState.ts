/**
 * 速度线页面态快照（ADR-314 D3，2026-11-08）
 *
 * 背景：速度线的主用途是「调速度看落点」，而进图鉴需要离开页面。路由离开即卸载
 * `SpeedRankingPage`，页面态（筛选 / 搜索词 / 查看模式 / 颠倒 / 清印记 / 定位浮窗档位）
 * 与壳层滚动位都会丢，返回时用户观感即「页面刷新了」。本模块保存**进图鉴前的最后一次
 * 页面态**，供「图鉴 → 速度线」回跳时一次性还原。
 *
 * 关键口径（刻意如此，改动前先看 ADR-314 §二）：
 * - **内存级、一次性**：不写 `localStorage` / `sessionStorage`。场景态（尤其 2026-11-05
 *   裁定的「颠倒速度不持久化」）不得沉淀成用户偏好；从工具 Hub 正常进入速度线仍是默认态。
 * - **只存 id，不存对象**：目标形态记 `{familyId, formId}`，返回时按**当前图鉴目录**解析
 *   （`resolveSpeedLineTargets`）；数据包热更后形态集合可能变化，存对象会持有过期引用。
 * - 快照仅由页面在「点击浮窗头像进图鉴」时写入（`save`），页面挂载时 `peek` 取用并
 *   `clear`，避免二次挂载重复还原。
 *
 * ✅ 符合 L1-003（纯数据 + 纯函数，无 UI 依赖）、L1-007（本模块无任何样式/文案）
 */
import type { MarkClearType } from './markClear';
import type { FeatureKey, PetFamily } from './petCatalog';
import type { PetFormMatch, SpeedBonus, SpeedNatureLevel } from '../core/speedCompareCore';

/** 定位浮窗快照：目标形态列表 + 活动下标 + 档位（决定返回后浮窗的呈现，含「前 N%」定位） */
export interface SpeedLinePanelSnapshot {
  /** 浮窗来源：`search` = 搜索提交命中（多个形态可切换）；`tile` = 点击速度线瓦片直选（单形态） */
  source: 'search' | 'tile';
  /** 目标形态（家族 id + 形态 id，顺序 = 浮窗形态瓦片行顺序） */
  targets: Array<{ familyId: number; formId: number }>;
  /** 浮窗内当前活动的形态下标（多命中时用户切过形态） */
  index: number;
  natureLevel: SpeedNatureLevel;
  ivUserView: number;
  bonus: SpeedBonus;
}

/** 页面态快照（字段与 `SpeedRankingPage` 的页面级状态一一对应） */
export interface SpeedLineReturnSnapshot {
  query: string;
  typeFilter: string | null;
  featureFilter: FeatureKey;
  viewMode: 'base' | 'trait';
  inverted: boolean;
  /** 清印记标记多选（序列化态；Set 不进快照，避免同一对象被页面继续改写） */
  markClearTypes: MarkClearType[];
  /** 定位浮窗（null = 离开时未打开） */
  panel: SpeedLinePanelSnapshot | null;
  /** 壳层滚动容器（`<main>`）的 scrollTop；还原时夹取为非负数 */
  scrollTop: number;
}

/** 待还原快照（模块级单槽：同一时刻只可能有「最近一次进图鉴」的那份） */
let pending: SpeedLineReturnSnapshot | null = null;

/** 进入图鉴前写入快照（后写覆盖先写：用户连续两次点头像只认最后一次） */
export function saveSpeedLineReturnSnapshot(snapshot: SpeedLineReturnSnapshot): void {
  pending = { ...snapshot, scrollTop: Math.max(0, Math.floor(snapshot.scrollTop) || 0) };
}

/** 读取待还原快照（不消费；页面挂载期可能被渲染两次读取，消费必须留给 `clear`） */
export function peekSpeedLineReturnSnapshot(): SpeedLineReturnSnapshot | null {
  return pending;
}

/** 消费快照（页面挂载后调用：保证「返回」只还原一次，后续正常进入仍为默认态） */
export function clearSpeedLineReturnSnapshot(): void {
  pending = null;
}

/**
 * 按 id 解析浮窗目标形态（纯函数，返回顺序 = 快照顺序，缺失项静默跳过）。
 *
 * 缺失原因可能是数据包热更后形态被移除 / 家族 id 调整 —— 跳过而不是抛错：
 * 只剩部分形态时仍还原浮窗（首个命中即活动项），全部缺失则浮窗不还原（页面回落为无浮窗）。
 */
export function resolveSpeedLineTargets(
  families: PetFamily[],
  targets: Array<{ familyId: number; formId: number }>,
): PetFormMatch[] {
  const out: PetFormMatch[] = [];
  for (const target of targets) {
    const family = families.find((f) => f.id === target.familyId);
    const form = family?.forms.find((f) => f.formId === target.formId);
    if (family && form) out.push({ family, form });
  }
  return out;
}
