/**
 * 主题状态管理（Zustand）—— ADR-274 主题选择容器
 *
 * 三态模式（浅色 / 深色 / 跟随系统）沿用既有语义与持久化习惯，在此基础上增加：
 * - `packId`：当前主题包（内置 4 套 + 用户包，见 shared-ui `builtinThemes`）；
 * - `overrides`：用户稀疏覆盖（accent / 圆角倍率 / 动效倍率 / 字体族档）。
 *
 * 单一写入点：本 store 解析（resolveTheme）并应用（applyThemeVars）——页面不得自写
 * `data-theme` 或变量（L1-014 / ADR-274 §4.2）。
 *
 * 字段契约：
 * - preference：用户偏好（light/dark/system），持久化到 `loy.theme.v2`
 * - mode：实际生效主题（light/dark）。preference=system 时随系统实时变化
 * - packId / overrides：主题包与用户覆盖（同一键持久化，避免多键不同步）
 *
 * 迁移（ADR-274 §4.1）：旧键 `loy_web_theme_mode` 仍在读——light/dark/system 原值映射为
 * `{packId:'builtin.mist', mode:<原值>}`，视觉零变化（mist 与 tokens.json 逐键一致）。
 *
 * 默认值对齐 Flutter Web 分支（kIsWeb → ThemeMode.light，2026-08-11 用户反馈：
 * 避免跟随系统黑夜导致网页版默认暗色）。
 *
 * ✅ 符合 L1-004（先设计数据流再编写 UI）、L1-014（状态提升）、L2-007（读订阅分离）
 * ✅ 符合 ADR-274 D-3（三层解析链；本文件只编排，解析在 shared-ui 纯函数里）
 */
import { create } from 'zustand';
import {
  applyThemeVars,
  builtinThemes,
  DEFAULT_SELECTION,
  importThemePack,
  resolveModePreference,
  resolveTheme,
  THEME_SELECTION_KEY,
  toUserCopy,
  type ThemeModePreference,
  type ThemeOverrides,
  type ThemePack,
} from '@loyshowdown/shared-ui';
import { safeStorage } from '../utils/safeStorage';
import { getHostColorScheme } from '../host/hostBridge';
import {
  loadUserPacks,
  removeUserPack,
  upsertUserPack,
} from '../services/themePackStorage';

export type ThemePreference = ThemeModePreference;
export type ResolvedTheme = 'light' | 'dark';

/** 旧键（迁移来源，只读不删；一个版本周期后清理） */
const LEGACY_STORAGE_KEY = 'loy_web_theme_mode';
/** 新键：packId + mode + overrides 同存，避免多键不同步 */
const STORAGE_KEY = THEME_SELECTION_KEY;

interface PersistedSelection {
  packId: string;
  mode: ThemePreference;
  overrides: ThemeOverrides;
}

interface ThemeState {
  /** 用户偏好（三态，持久化） */
  preference: ThemePreference;
  /** 实际生效主题（数据消费方读它；system 态随系统实时刷新） */
  mode: ResolvedTheme;
  /** 当前主题包 id */
  packId: string;
  /** 用户稀疏覆盖 */
  overrides: ThemeOverrides;
  /** 用户主题包（本地存储载入；内置包不在其中） */
  userPacks: ThemePack[];
  /** 顶栏快捷切换：从当前生效主题翻转到另一侧（落为显式偏好） */
  toggleTheme: () => void;
  /** 三选入口（Settings/Profile 外观设置） */
  setPreference: (preference: ThemePreference) => void;
  /** 兼容旧签名：等价 setPreference(light|dark) */
  setMode: (mode: ResolvedTheme) => void;
  /** 切换主题包（保留 mode 与 overrides，由解析器 clamp） */
  setPack: (packId: string) => void;
  /** 更新用户覆盖（传 undefined 的键表示清除） */
  setOverrides: (patch: Partial<ThemeOverrides>) => void;
  /** 恢复默认：默认主题 + 保留当前模式 + 清空覆盖 */
  resetTheme: () => void;
  /** 导入主题文件文本（.loytheme）：校验通过后落盘并切到该主题 */
  importPackText: (text: string) => { ok: boolean; errors: string[]; warnings: string[] };
  /** 另存为自定义副本（把当前覆盖折进包，切到副本） */
  saveAsCopy: () => { ok: boolean; errors: string[]; packId?: string };
  /** 删除用户主题（若正在使用则回落默认主题） */
  deletePack: (id: string) => void;
}

const prefersDark = window.matchMedia('(prefers-color-scheme: dark)');

/**
 * 系统深浅色的唯一读点：原生壳内优先用宿主上报的 colorScheme
 * （WebView 的 prefers-color-scheme 受宿主主题影响可能恒为 light，ADR-385），
 * 纯 Web / 桌面旧路径回落 matchMedia。
 */
function systemPrefersDark(): boolean {
  const hostScheme = getHostColorScheme();
  if (hostScheme) return hostScheme === 'dark';
  return prefersDark.matches;
}

const PACKS = new Map<string, ThemePack>(builtinThemes.map((pack) => [pack.id, pack]));

/** 载入用户包并登记（坏数据已在存储层丢弃并计数，这里不再二次校验） */
const USER_PACKS_INIT = loadUserPacks();
for (const pack of USER_PACKS_INIT.packs) PACKS.set(pack.id, pack);

/** 找不到包（用户包被删/损坏）→ 回落默认主题，不打断用户（ADR-274 §4.4 降级） */
function packOf(packId: string): ThemePack {
  return PACKS.get(packId) ?? PACKS.get(DEFAULT_SELECTION.packId) ?? builtinThemes[0];
}

function readPersisted(): PersistedSelection {
  const raw = safeStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedSelection>;
      const mode: ThemePreference =
        parsed.mode === 'light' || parsed.mode === 'dark' || parsed.mode === 'system'
          ? parsed.mode
          : DEFAULT_SELECTION.mode;
      return {
        packId: typeof parsed.packId === 'string' ? parsed.packId : DEFAULT_SELECTION.packId,
        mode,
        overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
      };
    } catch {
      /* 坏数据按默认处理（下方继续尝试旧键） */
    }
  }
  const legacy = safeStorage.getItem(LEGACY_STORAGE_KEY);
  const mode: ThemePreference =
    legacy === 'light' || legacy === 'dark' || legacy === 'system' ? legacy : DEFAULT_SELECTION.mode;
  return { packId: DEFAULT_SELECTION.packId, mode, overrides: {} };
}

function persist(selection: PersistedSelection) {
  safeStorage.setItem(STORAGE_KEY, JSON.stringify(selection));
}

/** 解析 + 应用（唯一写入点；失败只影响首帧快照，不影响内存状态） */
function applySelection(mode: ThemePreference, packId: string, overrides: ThemeOverrides): ResolvedTheme {
  const resolvedMode = resolveModePreference(mode, systemPrefersDark());
  // 防御：内置包产物异常为空时不要崩在启动路径上（保持 index.html 内联默认主题即可）
  if (PACKS.size > 0) {
    applyThemeVars(resolveTheme(packOf(packId), resolvedMode, overrides));
  }
  return resolvedMode;
}

function currentSelection(state: ThemeState): PersistedSelection {
  return { packId: state.packId, mode: state.preference, overrides: state.overrides };
}

const initial = readPersisted();

export const useThemeStore = create<ThemeState>((set, get) => {
  const commit = (next: PersistedSelection) => {
    persist(next);
    const mode = applySelection(next.mode, next.packId, next.overrides);
    set({ preference: next.mode, packId: next.packId, overrides: next.overrides, mode });
  };

  return {
    preference: initial.mode,
    packId: initial.packId,
    overrides: initial.overrides,
    userPacks: USER_PACKS_INIT.packs,
    mode: resolveModePreference(initial.mode, systemPrefersDark()),

    toggleTheme: () => {
      const next: ResolvedTheme = get().mode === 'dark' ? 'light' : 'dark';
      commit({ ...currentSelection(get()), mode: next });
    },

    setPreference: (preference) => commit({ ...currentSelection(get()), mode: preference }),

    setMode: (mode) => get().setPreference(mode),

    setPack: (packId) => commit({ ...currentSelection(get()), packId }),

    setOverrides: (patch) => {
      const merged: ThemeOverrides = { ...get().overrides };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete merged[key as keyof ThemeOverrides];
        else (merged as Record<string, unknown>)[key] = value;
      }
      commit({ ...currentSelection(get()), overrides: merged });
    },

    resetTheme: () =>
      commit({ packId: DEFAULT_SELECTION.packId, mode: get().preference, overrides: {} }),

    importPackText: (text) => {
      const result = importThemePack(text);
      if (!result.pack) {
        return { ok: false, errors: result.diagnostics.errors, warnings: result.diagnostics.warnings };
      }
      const saved = upsertUserPack(result.pack);
      if (!saved.ok) return { ok: false, errors: saved.errors, warnings: result.diagnostics.warnings };
      PACKS.set(result.pack.id, result.pack);
      set({ userPacks: loadUserPacks().packs });
      commit({ ...currentSelection(get()), packId: result.pack.id });
      return { ok: true, errors: [], warnings: result.diagnostics.warnings };
    },

    saveAsCopy: () => {
      const state = get();
      const copy = toUserCopy(packOf(state.packId), state.overrides);
      const saved = upsertUserPack(copy);
      if (!saved.ok) return { ok: false, errors: saved.errors };
      PACKS.set(copy.id, copy);
      set({ userPacks: loadUserPacks().packs });
      commit({ packId: copy.id, mode: state.preference, overrides: {} });
      return { ok: true, errors: [], packId: copy.id };
    },

    deletePack: (id) => {
      if (!PACKS.has(id) || !id.startsWith('user.')) return;
      removeUserPack(id);
      PACKS.delete(id);
      const remaining = loadUserPacks().packs;
      if (get().packId === id) {
        commit({ packId: DEFAULT_SELECTION.packId, mode: get().preference, overrides: {} });
      }
      set({ userPacks: remaining });
    },
  };
});

/** 首帧后首次应用（index.html 的 theme-boot 已用快照兜底，这里补齐状态并纠正漂移） */
applySelection(initial.mode, initial.packId, initial.overrides);

/** prefers-color-scheme 变更实时生效（仅 system 偏好，对齐 Flutter ThemeMode.system 语义） */
prefersDark.addEventListener('change', () => {
  const state = useThemeStore.getState();
  if (state.preference !== 'system') return;
  const mode = resolveModePreference('system', systemPrefersDark());
  applyThemeVars(resolveTheme(packOf(state.packId), mode, state.overrides));
  useThemeStore.setState({ mode });
});

/**
 * 原生壳体上报的系统深浅色变化（Host Bridge v1 加法，ADR-385）：
 * Activity 的 onConfigurationChanged 会更新 `__LOY_HOST_COLOR_SCHEME__` 并派发本事件。
 * 仅 system 偏好跟随（用户显式 light/dark 不被系统覆盖）。
 */
if (typeof window !== 'undefined') {
  window.addEventListener('loy:color-scheme', () => {
    const state = useThemeStore.getState();
    if (state.preference !== 'system') return;
    const mode = resolveModePreference('system', systemPrefersDark());
    applyThemeVars(resolveTheme(packOf(state.packId), mode, state.overrides));
    useThemeStore.setState({ mode });
  });
}

/** 多标签页同步（ADR-274 §4.5）：另一标签改了主题 → 本标签跟随（不再各写各的） */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    const next = readPersisted();
    useThemeStore.setState({
      preference: next.mode,
      packId: next.packId,
      overrides: next.overrides,
      mode: resolveModePreference(next.mode, systemPrefersDark()),
    });
  });
}
