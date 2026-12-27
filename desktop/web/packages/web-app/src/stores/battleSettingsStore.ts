/**
 * 战斗设置全局 Store（Zustand · 对齐 Android SettingsDataStore 战斗相关字段）
 *
 * 管理项：
 * - allowAiOpponent：允许匹配 AI 对手（默认 true，对齐 Flutter BattleSettings）
 * - acceptChallengeEnabled：接收「神秘人」对战挑战（默认 true，对齐 Flutter/Android）
 * - recordMode：对局记录模式（manual=手动 / auto=自动，默认 manual，对齐 Android KEY_RECORD_MODE）
 * - eventDisplaySpeed：事件展示速度（B7 · 对齐 Flutter EventDisplaySpeed：
 *   控制回合事件浮层 TurnEventBanner 逐条展示的间隔，默认 normal=0.6s/条）
 * - autoBattleSummary：对局结束自动生成对局总结（ADR-493 D3；2026-12-25 起默认开并引导确认；
 *   消耗用户 BYOK 模型额度；显式关闭过则保留关闭）
 * - backfillAiAdvice：赛后补全 AI 建议（实验性；默认关；单独开关，委婉口径）
 *
 * 迁移说明：
 * - 旧 key `loy_web_battle_settings` → 新 key `loy.battle_settings.v2`（首启自动迁移）
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L1-005（UI 经状态容器取数）、L1-008（配置集中管理）
 */
import { create } from 'zustand';

/** 新存储 key（版本化，与旧 localStorage 键隔离） */
const STORAGE_KEY = 'loy.battle_settings.v2';
/** 旧存储 key（SettingsPage 内联实现遗留，首启迁移后不再读取） */
const LEGACY_KEY = 'loy_web_battle_settings';

/** 事件展示速度档位（对齐 Flutter EventDisplaySpeed 枚举） */
export type EventDisplaySpeed = 'slow' | 'normal' | 'fast';

/** 各档位逐条展示间隔毫秒数（对齐 Flutter EventDisplaySpeed.millisPerEvent：慢 1.2s / 正常 0.6s / 快 0.2s） */
export const EVENT_DISPLAY_SPEED_MILLIS: Record<EventDisplaySpeed, number> = {
  slow: 1200,
  normal: 600,
  fast: 200,
};

export interface BattleSettingsState {
  allowAiOpponent: boolean;
  acceptChallengeEnabled: boolean;
  recordMode: 'manual' | 'auto';
  eventDisplaySpeed: EventDisplaySpeed;
  /** ADR-493 D3：对局结束自动生成对局总结（2026-12-25 起默认开并引导确认）。 */
  autoBattleSummary: boolean;
  /** 2026-12-25：赛后补全 AI 建议（实验性；默认关；单独开关，委婉口径）。 */
  backfillAiAdvice: boolean;
  /** ADR-568：两项开关的本地显式设置时间戳（per-key LWW；0=本端从未显式设置）。 */
  autoBattleSummaryTs: number;
  backfillAiAdviceTs: number;
  /** 启动时从 localStorage 读取（含旧 key 迁移） */
  init: () => void;
  setAllowAiOpponent: (v: boolean) => void;
  setAcceptChallengeEnabled: (v: boolean) => void;
  setRecordMode: (m: 'manual' | 'auto') => void;
  setEventDisplaySpeed: (s: EventDisplaySpeed) => void;
  setAutoBattleSummary: (v: boolean) => void;
  setBackfillAiAdvice: (v: boolean) => void;
  /**
   * ADR-568：应用云端权威值（boot LWW 判定远端更新时调用）。
   * 与用户 setter 的区别：不打新时间戳（沿用云端 ts，防回环推高）、不回推云端。
   */
  applyRemoteBattleSettings: (remote: {
    autoBattleSummary?: { value: boolean; ts: number };
    backfillAiAdvice?: { value: boolean; ts: number };
  }) => void;
}

/** 默认值（对齐 Flutter lib/models/battle_settings.dart：两项均默认开启；autoBattleSummary 默认开；backfill 默认关） */
const DEFAULTS = {
  allowAiOpponent: true,
  acceptChallengeEnabled: true,
  recordMode: 'manual' as const,
  eventDisplaySpeed: 'normal' as const,
  autoBattleSummary: true,
  backfillAiAdvice: false,
  autoBattleSummaryTs: 0,
  backfillAiAdviceTs: 0,
};

interface CacheShape {
  allowAiOpponent?: boolean;
  acceptChallengeEnabled?: boolean;
  recordMode?: string;
  eventDisplaySpeed?: string;
  autoBattleSummary?: boolean;
  backfillAiAdvice?: boolean;
  /** ADR-568：per-key LWW 时间戳（缺省 0 = 本端从未显式设置） */
  autoBattleSummaryTs?: number;
  backfillAiAdviceTs?: number;
}

function loadCache(): CacheShape {
  // 优先读新 key
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as CacheShape;
  } catch { /* 忽略 */ }

  // 迁移：读旧 key 并写入新 key（一次性迁移）
  try {
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy) as CacheShape;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
      localStorage.removeItem(LEGACY_KEY);
      return parsed;
    }
  } catch { /* 忽略 */ }

  return {};
}

function saveCache(shape: CacheShape): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(shape));
  } catch {
    // 隐私浏览模式下不阻塞使用
  }
}

export const useBattleSettingsStore = create<BattleSettingsState>((set, get) => ({
  ...DEFAULTS,

  init: () => {
    const cached = loadCache();
    set({
      allowAiOpponent: cached.allowAiOpponent ?? DEFAULTS.allowAiOpponent,
      acceptChallengeEnabled: cached.acceptChallengeEnabled ?? DEFAULTS.acceptChallengeEnabled,
      recordMode: (cached.recordMode === 'auto' || cached.recordMode === 'manual')
        ? cached.recordMode
        : DEFAULTS.recordMode,
      eventDisplaySpeed: (cached.eventDisplaySpeed === 'slow' || cached.eventDisplaySpeed === 'normal' || cached.eventDisplaySpeed === 'fast')
        ? cached.eventDisplaySpeed
        : DEFAULTS.eventDisplaySpeed,
      autoBattleSummary: cached.autoBattleSummary ?? DEFAULTS.autoBattleSummary,
      backfillAiAdvice: cached.backfillAiAdvice ?? DEFAULTS.backfillAiAdvice,
      autoBattleSummaryTs: cached.autoBattleSummaryTs ?? DEFAULTS.autoBattleSummaryTs,
      backfillAiAdviceTs: cached.backfillAiAdviceTs ?? DEFAULTS.backfillAiAdviceTs,
    });
  },

  setAllowAiOpponent: (v) => {
    set({ allowAiOpponent: v });
    saveCache({ ...get(), allowAiOpponent: v });
  },

  setAcceptChallengeEnabled: (v) => {
    set({ acceptChallengeEnabled: v });
    saveCache({ ...get(), acceptChallengeEnabled: v });
  },

  setRecordMode: (m) => {
    set({ recordMode: m });
    saveCache({ ...get(), recordMode: m });
  },

  setEventDisplaySpeed: (s) => {
    set({ eventDisplaySpeed: s });
    saveCache({ ...get(), eventDisplaySpeed: s });
  },

  setAutoBattleSummary: (v) => {
    // ADR-568：显式设置打 per-key 时间戳 + 云推送（fire-and-forget；失败静默，
    // 本地已是真相，下次 boot 云拉取兜底对齐——同 uiPreferencesSync 口径）。
    const ts = Date.now();
    set({ autoBattleSummary: v, autoBattleSummaryTs: ts });
    saveCache({ ...get(), autoBattleSummary: v, autoBattleSummaryTs: ts });
    void pushBattleSetting('auto_battle_summary', v, ts);
  },

  setBackfillAiAdvice: (v) => {
    const ts = Date.now();
    set({ backfillAiAdvice: v, backfillAiAdviceTs: ts });
    saveCache({ ...get(), backfillAiAdvice: v, backfillAiAdviceTs: ts });
    void pushBattleSetting('backfill_ai_advice', v, ts);
  },

  applyRemoteBattleSettings: (remote) => {
    const next: Record<string, unknown> = {};
    if (remote.autoBattleSummary) {
      next.autoBattleSummary = remote.autoBattleSummary.value;
      next.autoBattleSummaryTs = remote.autoBattleSummary.ts;
    }
    if (remote.backfillAiAdvice) {
      next.backfillAiAdvice = remote.backfillAiAdvice.value;
      next.backfillAiAdviceTs = remote.backfillAiAdvice.ts;
    }
    if (Object.keys(next).length === 0) return;
    set(next);
    saveCache({ ...get(), ...next });
  },
}));

/**
 * ADR-568：开关云推送（fire-and-forget）。键与时间戳同批 PATCH，per-key LWW 判据依赖
 * 二者原子落库。未登录/离线静默失败——本地已是真相，下次 boot 拉取兜底对齐。
 */
async function pushBattleSetting(
  key: 'auto_battle_summary' | 'backfill_ai_advice',
  value: boolean,
  ts: number,
): Promise<void> {
  try {
    const { settingsApi } = await import('../api/settings');
    await settingsApi.patchUiPreferences({ [key]: value, [`${key}_ts`]: ts });
  } catch {
    /* 未登录 / 离线 / 服务端不可达：静默 */
  }
}
