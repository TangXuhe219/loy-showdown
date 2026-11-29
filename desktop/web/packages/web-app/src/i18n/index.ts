import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import zhCN from './locales/zh-CN.json';
import { DEFAULT_LOCALE, needsLocaleBundle } from './localePolicy';

/**
 * i18n 初始化（ADR-010 Web 端；ADR-425 D5 起非默认语言按需加载）
 *
 * 语言检测优先级：
 * 1. localStorage 持久化偏好（用户手动切换）
 * 2. 浏览器语言（navigator.language）
 * 3. 默认 zh-CN
 *
 * 切换语言后自动存储到 localStorage，下次启动恢复。
 *
 * **D5 语言包按需（2026-11-28）**：只 static import `zh-CN`（默认 + fallbackLng），
 * `en-US` 改为 `import()` 动态 chunk。收益：入口 chunk gzip 从 ≈515KB 降到 ≈300KB
 * （两份语言包 gzip 合计 211KB）。代价：英文用户在首帧到语言包到达之间看到中文
 * （fallbackLng 兜底），随后自动切换——这是**可见的**过渡态，不是静默降级。
 *
 * 失败语义（L1-019）：语言包加载失败 → `console.warn` 大声告警并**回退中文**，
 * 不把「EN 已选中但界面是中文」的状态留给用户。
 */

/** 语言包动态加载器（新增按需语言时改这张表 + localePolicy.ts 的 LAZY_LOCALES） */
const LOCALE_LOADERS: Record<string, () => Promise<{ default: Record<string, unknown> }>> = {
  'en-US': () => import('./locales/en-US.json'),
};

/** 在途加载去重（并发切换同一语言只拉一次） */
const loading = new Map<string, Promise<void>>();

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      'zh-CN': { translation: zhCN },
    },
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: ['zh-CN', 'en-US'],
    interpolation: {
      escapeValue: false, // React 已自动转义
    },
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: 'loyshowdown_language',
      caches: ['localStorage'],
    },
  });

/** 该语言包是否已在内存 */
function hasBundle(lang: string): boolean {
  return i18n.hasResourceBundle(lang, 'translation');
}

/**
 * 确保某语言的资源包已加载（幂等 + 在途去重）。
 * 默认语言 / 非懒加载语言立即 resolve。
 */
export function ensureLocale(lang: string | null | undefined): Promise<void> {
  if (!lang || !needsLocaleBundle(lang, hasBundle)) return Promise.resolve();
  const loader = LOCALE_LOADERS[lang];
  if (!loader) return Promise.resolve();

  const inflight = loading.get(lang);
  if (inflight) return inflight;

  const task = loader()
    .then((mod) => {
      const data = (mod.default ?? mod) as Record<string, unknown>;
      // deep=true / overwrite=true：允许后到的语言包覆盖（当前无占位，语义明确）
      i18n.addResourceBundle(lang, 'translation', data, true, true);
    })
    .finally(() => {
      loading.delete(lang);
    });
  loading.set(lang, task);
  return task;
}

/**
 * 启动补齐：英文浏览器用户的语言是 en-US 但包里没有资源，加载完成后切一次语言
 * 触发重渲染（i18next 在 changeLanguage 时发 languageChanged，react-i18next 据此
 * 重建订阅；addResourceBundle 本身不发事件）。
 */
function ensureBootLocale(): void {
  const lang = i18n.resolvedLanguage ?? i18n.language;
  if (!needsLocaleBundle(lang, hasBundle)) return;
  void ensureLocale(lang)
    .then(() => {
      if (i18n.language === lang) void i18n.changeLanguage(lang);
    })
    .catch((err: unknown) => {
      console.warn('[i18n] 启动语言包加载失败，保持中文', err);
      void i18n.changeLanguage(DEFAULT_LOCALE);
    });
}

// init 在检测阶段可能异步（caches 写入）：初始化完成后再补语言包；
// 若已同步初始化完，直接执行一次。
if (i18n.isInitialized) ensureBootLocale();
else i18n.on('initialized', ensureBootLocale);

export default i18n;
