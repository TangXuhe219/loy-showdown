import { useTranslation } from 'react-i18next';
import { useCallback } from 'react';
import { DEFAULT_LOCALE, needsLocaleBundle } from './localePolicy';
import { ensureLocale } from './index';

/**
 * 语言切换 hook（ADR-010 Web 端；ADR-425 D5 起语言包按需加载）。
 *
 * 使用方式：
 * ```tsx
 * const { t, language, setLanguage } = useLanguage();
 * // 显示翻译文本
 * <Text>{t('nav_tools')}</Text>
 * // 切换语言
 * <button onClick={() => setLanguage('en-US')}>English</button>
 * ```
 *
 * D5 行为（2026-11-28）：切到 `en-US` 时**先立即改语言**（按钮/设置项立刻反映选择，
 * 文案暂由 fallbackLng 显示中文），语言包在后台 `import()`，到达后重切一次触发重渲染。
 * 加载失败 → 大声告警 + 回退中文，不把「已选 EN 但界面中文」留给用户（L1-019）。
 */
export function useLanguage() {
  const { t, i18n } = useTranslation();

  const language = i18n.language;

  const setLanguage = useCallback(
    (lang: string) => {
      void i18n.changeLanguage(lang);
      // 持久化偏好（ADR-067 缺陷修复）：i18next-browser-languagedetector 的
      // detection.caches 仅在启动检测阶段写 localStorage，changeLanguage 不会写——
      // 缺修复时切换后刷新/重开页面会跳回原语言。键名与 detection.lookupLocalStorage 一致。
      const persist = (value: string) => {
        try {
          localStorage.setItem('loyshowdown_language', value);
        } catch {
          // 隐私模式 / 存储被禁时静默：切换仍当次生效，仅不跨会话记忆
        }
      };
      persist(lang);

      if (!needsLocaleBundle(lang, (l) => i18n.hasResourceBundle(l, 'translation'))) return;
      void ensureLocale(lang)
        .then(() => {
          // 资源到位后重切一次：addResourceBundle 不发 languageChanged，只有这里能让
          // react-i18next 重新渲染出英文文案。
          if (i18n.language === lang) void i18n.changeLanguage(lang);
        })
        .catch((err: unknown) => {
          console.warn('[i18n] 语言包加载失败，回退中文', err);
          persist(DEFAULT_LOCALE);
          void i18n.changeLanguage(DEFAULT_LOCALE);
        });
    },
    [i18n],
  );

  return { t, language, setLanguage };
}
