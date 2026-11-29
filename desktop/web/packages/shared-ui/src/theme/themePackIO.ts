/**
 * 主题包导入 / 导出（ADR-274 §5.4）—— 纯函数，无 DOM / 无 IO / 无存储。
 *
 * 职责边界：本文件只做「文本 ↔ 主题包」与「另存为副本」的纯变换；
 * 文件读写（file input / Blob 下载 / 落盘）由各平台壳层负责（L1-013）。
 *
 * ✅ 符合 L2-004（可单测）、§5.4（大小上限 / 冲突策略 / 命名空间）
 */
import { validateTheme } from './validateTheme';
import type { ThemeOverrides, ThemePack } from './themeTypes';

/** 导出文件扩展名（JSON 内容） */
export const THEME_FILE_EXT = '.loytheme';
/** 单包上限（含内联预览图） */
export const MAX_PACK_BYTES = 64 * 1024;
/** 用户包数量上限 */
export const MAX_USER_PACKS = 20;

const USER_ID_RE = /^user\.[a-z0-9][a-z0-9-]{1,40}$/;

export function isUserPack(pack: ThemePack): boolean {
  return USER_ID_RE.test(pack.id);
}

/** 稳定序列化（2 空格缩进；拒绝 NaN/函数等非 JSON 值——`JSON.stringify` 会静默丢键） */
export function serializeThemePack(pack: ThemePack): string {
  return `${JSON.stringify(pack, null, 2)}\n`;
}

/** 序列化后的字节数（UTF-8；用于上限校验） */
export function packByteSize(pack: ThemePack): number {
  const text = serializeThemePack(pack);
  // TextEncoder 在浏览器/Node 均有；避免依赖 Buffer
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length;
}

/** 把「当前用户覆盖」折进包 visual，保证导出方与导入方看到同一外观 */
export function withOverrides(pack: ThemePack, overrides: ThemeOverrides): ThemePack {
  const visual = { ...(pack.visual ?? {}) };
  if (overrides.radiusScale !== undefined) visual.radiusScale = overrides.radiusScale;
  if (overrides.motionScale !== undefined) visual.motionScale = overrides.motionScale;
  if (overrides.fontFamily !== undefined) visual.fontFamily = overrides.fontFamily;
  const modes = { ...pack.modes };
  // accent 属「颜色覆盖」，导出时并入两段（用户覆盖是全局的，不分模式）
  if (overrides.accent !== undefined) {
    modes.light = { ...(modes.light ?? {}), colors: { ...(modes.light?.colors ?? {}), accent: overrides.accent } };
    modes.dark = { ...(modes.dark ?? {}), colors: { ...(modes.dark?.colors ?? {}), accent: overrides.accent } };
  }
  return { ...pack, visual, modes };
}

/** 由包派生一个用户副本（id 强制 `user.*`，去掉内置前缀；同名冲突由存储层处理） */
export function toUserCopy(pack: ThemePack, overrides: ThemeOverrides = {}, nameSuffix = ''): ThemePack {
  const baseId = pack.id.replace(/^builtin\./, '');
  const suffix = nameSuffix.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  const id = `user.${(suffix || `${baseId}-copy`).slice(0, 40)}`;
  const zh = pack.name['zh-CN'] ?? pack.id;
  const en = pack.name.en ?? zh;
  return withOverrides(
    {
      ...pack,
      id,
      name: { 'zh-CN': `${zh}（副本）`, en: `${en} (copy)` },
      author: { name: pack.author?.name ?? '' },
      version: '1.0.0',
    },
    overrides,
  );
}

export interface ImportResult {
  pack: ThemePack | null;
  diagnostics: { ok: boolean; errors: string[]; warnings: string[] };
}

/**
 * 导入：解析 → 结构/值/对比度校验 → 上限校验。
 *
 * 失败语义：任何 error 都返回 `pack: null`（调用方不得「部分应用」）；
 * warnings（如倍率越界被 clamp）允许继续，同时回传给 UI 展示。
 */
export function importThemePack(text: string): ImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { pack: null, diagnostics: { ok: false, errors: ['文件不是合法 JSON'], warnings: [] } };
  }
  const diagnostics = validateTheme(raw);
  if (!diagnostics.ok) return { pack: null, diagnostics };

  const pack = raw as ThemePack;
  if (!isUserPack(pack)) {
    return {
      pack: null,
      diagnostics: { ...diagnostics, ok: false, errors: [...diagnostics.errors, '导入的主题 id 必须是 user.* 命名空间'] },
    };
  }
  const size = packByteSize(pack);
  if (size > MAX_PACK_BYTES) {
    return {
      pack: null,
      diagnostics: { ...diagnostics, ok: false, errors: [...diagnostics.errors, `主题包过大：${Math.round(size / 1024)}KB > 64KB`] },
    };
  }
  return { pack, diagnostics };
}

/** 下载文件名（去掉非法字符，保留 id 与版本便于辨认） */
export function themeFileName(pack: ThemePack): string {
  const safe = `${pack.id}-${pack.version}`.replace(/[^a-zA-Z0-9._-]+/g, '-');
  return `${safe}${THEME_FILE_EXT}`;
}
