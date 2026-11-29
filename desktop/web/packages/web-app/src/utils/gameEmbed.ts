/**
 * 游戏资源引用（game embed）数据契约（单一真相源）。
 *
 * 文章正文里 insert 为 {"game": {...}} 的对象代表一条游戏资源引用
 * （精灵/技能/属性/血脉/魔法/特性），字段来源对齐 Flutter GameEmbedData 的 Delta 线格式：
 *   kind → 引用类型；n/f/ft/uid/e/t/d → name/formName/formType/formUid/element/bloodlineType/displayName
 *
 * 本模块同时被两处消费（避免字段清单复制粘贴漂移，L2-011）：
 * 1. deltaToHtml.ts —— 解析 delta 对象 → GameEmbedData，序列化为 data-* 占位节点；
 * 2. ArticleGameEmbed.tsx —— 渲染层从 DOM 节点的 data-* 反解析回对象。
 *
 * ✅ 符合 L1-012（契约字段跨端一致，字段名/取值固定）
 */

/** 游戏资源引用类型（与 Flutter GameEmbedKind 枚举一致） */
export type GameEmbedKind = 'pet' | 'skill' | 'type' | 'bloodline' | 'magic' | 'trait';

/** 游戏资源引用数据（字段有默认空值，缺失时渲染回退） */
export interface GameEmbedData {
  kind: string;
  name: string; // n
  formName: string; // f
  formType: string; // ft
  formUid: string; // uid
  element: string; // e
  bloodlineType: string; // t
  displayName: string; // d
}

/** data-* 属性名（渲染层从 DOM 反解析依据） */
export const GAME_EMBED_ATTRS = {
  kind: 'data-kind',
  name: 'data-name',
  formName: 'data-form-name',
  formType: 'data-form-type',
  formUid: 'data-form-uid',
  element: 'data-element',
  bloodlineType: 'data-bloodline-type',
  displayName: 'data-display-name',
} as const;

/** 展示文本：displayName 非空优先，否则 name（对齐 Flutter GameEmbedData.displayText）。 */
export function gameEmbedDisplayText(data: GameEmbedData): string {
  return data.displayName !== '' ? data.displayName : data.name;
}

/** 解析 insert 为 {game: {...}} 的资源引用。name/displayName 任一非空即视为有效（未知 kind 也降级保留）。 */
export function parseGameEmbed(game: Record<string, unknown>): GameEmbedData | null {
  // 兼容两种生产数据形态：① 扁平 {game:{kind,n,f,ft,uid,e,t,d}}；
  // ② data 嵌套 {game:{kind,data:{n,f,ft,uid,e,t,d}}}（loyshowdown.com 真实文章实测形态）。
  const data = typeof game['data'] === 'object' && game['data'] != null && !Array.isArray(game['data'])
    ? (game['data'] as Record<string, unknown>)
    : {};
  const get = (k: string): string => {
    const direct = game[k];
    if (typeof direct === 'string') return direct;
    const nested = data[k];
    return typeof nested === 'string' ? nested : '';
  };
  const kind = get('kind');
  const name = get('n');
  const displayName = get('d');
  if (kind === '' && name === '' && displayName === '') return null;
  return {
    kind,
    name,
    formName: get('f'),
    formType: get('ft'),
    formUid: get('uid'),
    element: get('e'),
    bloodlineType: get('t'),
    displayName,
  };
}

/** 从 DOM 节点的 data-* 属性反解析回 GameEmbedData（渲染层水合用）。 */
export function gameEmbedFromElement(el: HTMLElement): GameEmbedData {
  const read = (k: keyof typeof GAME_EMBED_ATTRS) => el.getAttribute(GAME_EMBED_ATTRS[k]) ?? '';
  return {
    kind: read('kind'),
    name: read('name'),
    formName: read('formName'),
    formType: read('formType'),
    formUid: read('formUid'),
    element: read('element'),
    bloodlineType: read('bloodlineType'),
    displayName: read('displayName'),
  };
}
