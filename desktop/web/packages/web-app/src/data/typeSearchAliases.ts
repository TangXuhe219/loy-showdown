/**
 * 属性名搜索别名（ADR-430，2026-11-29）——英文属性键 → 可搜索名称。
 *
 * # 为什么
 * 种子数据 `pets.json` 的 `primary_type` / `secondary_type` 是**英文键**（water/grass…），
 * 中文属性名只存在于展示层（shared-ui `getTypeName` 的 i18n 映射）。搜索核心直接比英文键，
 * 导致「水」这类属性名查询在精灵分区零命中（实测：主形态水系家族 64 个，搜「水」仅按名字
 * 命中 11 条）。本模块把 `types.json`（name_en / name_zh）转成「英文键 → 别名」映射，
 * 供 `core/globalSearch` 的属性字段匹配使用（与展示口径同源，不另造一份属性名表）。
 *
 * # 口径
 * - 数据真相源：种子库 `types.json`（`seedDataSource.loadTypes`），本模块只做内存映射；
 * - 别名 = 中文名（水）+ 口语「X系」（水系）——特性/技能描述里用的就是「水系技能」说法；
 * - 只读、内存缓存、失败返回空映射由调用方决定（可选数据，缺失不阻断搜索，L1-019 显式降级）。
 *
 * ✅ 符合 L1-001（数据层，无 UI 依赖）、L1-016（属性名单一真相源）、L2-004（可单测：build 为纯函数）
 */
import { seedDataSource } from './seedDataSource';

/** 英文属性键 → 该属性的可搜索名称（不含英文键本身） */
export type TypeSearchAliases = Readonly<Record<string, readonly string[]>>;

/** types.json 的一行（只取本模块需要的字段，容忍缺列） */
export interface TypeNameRow {
  name_en?: string | null;
  name_zh?: string | null;
}

/**
 * 由 types 行构造别名表（纯函数，单测入口）。
 * 未知/空行跳过；中文名缺失时该属性只有英文键可搜（保持原行为）。
 */
export function buildTypeSearchAliases(types: readonly TypeNameRow[]): TypeSearchAliases {
  const map: Record<string, string[]> = {};
  for (const entry of types) {
    const key = (entry.name_en ?? '').trim().toLowerCase();
    if (!key) continue;
    const zh = (entry.name_zh ?? '').trim();
    if (!zh) continue;
    map[key] = [zh, `${zh}系`];
  }
  return map;
}

let cache: TypeSearchAliases | null = null;
let inflight: Promise<TypeSearchAliases> | null = null;

/** 加载属性名别名表（内存缓存，幂等；失败可由调用方 catch 后回退空映射） */
export async function loadTypeSearchAliases(): Promise<TypeSearchAliases> {
  if (cache) return cache;
  inflight ??= seedDataSource
    .loadTypes()
    .then(({ types }) => {
      const built = buildTypeSearchAliases(types);
      cache = built;
      inflight = null;
      return built;
    })
    .catch((error: unknown) => {
      inflight = null;
      throw error;
    });
  return inflight;
}
