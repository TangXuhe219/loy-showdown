/**
 * 技能图鉴搜索「返回还原」快照（ADR-382 扩展，2026-11-22）。
 *
 * 与 `toolsSearchReturnState` 同口径：内存级一次性、不写 storage、不覆盖刷新；
 * 保存条件词 + 属性/分类筛选 + 壳层 `<main>` 滚动位，返回挂载时整组还原。
 *
 * ✅ 符合 L1-003（纯数据，无 UI 依赖）、L1-007（无样式/文案）
 */

/** 技能图鉴页面态快照 */
export interface SkillListReturnSnapshot {
  /** 已添加的搜索条件词（顺序 = 添加顺序） */
  terms: string[];
  /** 属性筛选（null = 不限） */
  typeFilter: string | null;
  /** 分类筛选（null = 不限） */
  categoryFilter: string | null;
  /** 是否处于「放宽为任一命中」并集模式 */
  loose: boolean;
  /** 壳层滚动容器的 scrollTop */
  scrollTop: number;
}

let pending: SkillListReturnSnapshot | null = null;

/** 跳转前写入快照（后写覆盖先写） */
export function saveSkillListReturnSnapshot(snapshot: SkillListReturnSnapshot): void {
  pending = {
    terms: [...snapshot.terms],
    typeFilter: snapshot.typeFilter,
    categoryFilter: snapshot.categoryFilter,
    loose: !!snapshot.loose,
    scrollTop: Math.max(0, Math.floor(snapshot.scrollTop) || 0),
  };
}

/** 读取待还原快照（不消费；挂载期可能渲染两次，消费留给 `clear`） */
export function peekSkillListReturnSnapshot(): SkillListReturnSnapshot | null {
  return pending ? { ...pending, terms: [...pending.terms] } : null;
}

/** 消费快照（还原完成后调用） */
export function clearSkillListReturnSnapshot(): void {
  pending = null;
}
