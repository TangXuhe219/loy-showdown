/**
 * 语言包加载策略（ADR-425 D5 · 纯判定，无副作用，可单测）
 *
 * 背景：`i18n/index.ts` 原先 static import zh-CN + en-US 两份 JSON（738KB 原 /
 * 211KB gzip），合计占入口 chunk gzip 的 ≈41%，而用户一次只用一种语言。
 *
 * 现在：默认语言（zh-CN）仍内联（首帧必须有文案，且它是 fallbackLng）；
 * 其它语言走 `import()` 动态加载。
 *
 * 为什么把判定单独放一个文件：`i18n/index.ts` 会 import i18next +
 * i18next-browser-languagedetector（依赖 window/document），Node 单测里不可导入；
 * 判定逻辑抽出来后测试只依赖这一个纯模块。
 */

/** 默认语言（内联打包 + fallbackLng） */
export const DEFAULT_LOCALE = 'zh-CN';

/** 走动态 import 的语言（首屏不打包） */
export const LAZY_LOCALES: readonly string[] = ['en-US'];

/**
 * 该语言是否需要按需拉取语言包。
 *
 * @param lang 目标语言
 * @param hasBundle 判断「该语言资源是否已在内存里」的探针（生产传
 *        `(l) => i18n.hasResourceBundle(l, 'translation')`）
 */
export function needsLocaleBundle(
  lang: string | null | undefined,
  hasBundle: (lang: string) => boolean,
): boolean {
  if (!lang) return false;
  if (lang === DEFAULT_LOCALE) return false;
  if (!LAZY_LOCALES.includes(lang)) return false;
  return !hasBundle(lang);
}
