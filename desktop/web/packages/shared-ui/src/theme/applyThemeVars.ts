/**
 * 主题应用层（ADR-274 §4.2 / §4.3）—— 全站**唯一**的 DOM 主题写入点。
 *
 * 写入形态：一个 `<style id="loy-theme-vars">:root{...}</style>`（全部变量已按当前模式解析
 * 完毕，因此不需要 `[data-theme=dark]` 选择器）+ `documentElement.dataset.theme`（兼容期保留，
 * 既有 `article-content.css` 等仍按属性选择器取值）。
 *
 * 首帧防闪：同时把「已解析变量」压缩为快照写 localStorage（≤ 8KB），由 index.html 的
 * theme-boot 块在首帧同步回放（生成器维护，见 tools/gen_tokens.py）。
 *
 * ✅ 符合 L1-009（不在渲染入口解析/建大对象——本函数由状态容器在切换时调用一次）
 * ✅ 符合 L1-013（不触碰网络/文件；localStorage 是 allowed 的 UI 偏好存储）
 */
import type { ResolvedTheme } from './themeTypes';

export const THEME_STYLE_ID = 'loy-theme-vars';
/** 首帧快照键（theme-boot 块读取，二者必须一致） */
export const THEME_SNAPSHOT_KEY = 'loy.theme.snapshot';
/** 用户选择状态键（v2；旧键 loy_web_theme_mode 由 store 迁移） */
export const THEME_SELECTION_KEY = 'loy.theme.v2';

/** 快照体积上限：超过则不写（首帧回落到默认主题，而非塞爆 localStorage） */
const SNAPSHOT_MAX_CHARS = 8192;

/** 变量名合法性（写入前最后一道闸：即便上游被污染也不会注入额外声明） */
const VAR_NAME_RE = /^--loy-[a-z0-9-]+$/;
const VAR_VALUE_FORBIDDEN = /[;{}<>\\]/;

/** 解析结果 → `:root{...}` 文本（键排序保证幂等，便于对比/测试） */
export function resolvedToCss(resolved: ResolvedTheme): string {
  const entries = Object.entries(resolved.vars)
    .filter(([k, v]) => VAR_NAME_RE.test(k) && !VAR_VALUE_FORBIDDEN.test(String(v)))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `:root{${entries.map(([k, v]) => `${k}:${v}`).join(';')}}`;
}

function isBrowser(): boolean {
  return typeof document !== 'undefined' && typeof window !== 'undefined';
}

/**
 * 应用主题（幂等）。返回是否成功写入 DOM。
 *
 * @param resolved 已解析结果
 * @param persist  是否写首帧快照（默认 true；预览态传 false，避免污染首帧）
 */
export function applyThemeVars(resolved: ResolvedTheme, persist = true): boolean {
  if (!isBrowser()) return false;

  const css = resolvedToCss(resolved);
  let el = document.getElementById(THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = THEME_STYLE_ID;
    document.head.appendChild(el);
  }
  if (el.textContent !== css) el.textContent = css;
  document.documentElement.setAttribute('data-theme', resolved.mode);

  if (persist) {
    const snapshot = JSON.stringify({ packId: resolved.packId, mode: resolved.mode, vars: resolved.vars });
    try {
      if (snapshot.length <= SNAPSHOT_MAX_CHARS) {
        window.localStorage.setItem(THEME_SNAPSHOT_KEY, snapshot);
      }
    } catch {
      /* 隐私模式/配额满：首帧回落默认主题，可接受 */
    }
  }
  return true;
}

/** 移除动态变量层（恢复 index.html 内联令牌块 = 默认主题） */
export function clearThemeVars(): void {
  if (!isBrowser()) return;
  document.getElementById(THEME_STYLE_ID)?.remove();
  document.documentElement.removeAttribute('data-theme');
  try {
    window.localStorage.removeItem(THEME_SNAPSHOT_KEY);
  } catch {
    /* ignore */
  }
}

/** 读取首帧快照（theme-boot 同源逻辑的 TS 版，供设置页展示/排障） */
export function readThemeSnapshot(): { packId: string; mode: string; vars: Record<string, string> } | null {
  if (!isBrowser()) return null;
  try {
    const raw = window.localStorage.getItem(THEME_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { packId?: string; mode?: string; vars?: Record<string, string> };
    if (!parsed || !parsed.vars) return null;
    return { packId: String(parsed.packId ?? ''), mode: String(parsed.mode ?? ''), vars: parsed.vars };
  } catch {
    return null;
  }
}
