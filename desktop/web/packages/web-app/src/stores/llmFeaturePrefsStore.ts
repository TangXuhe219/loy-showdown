/**
 * 按功能（对话位）持久化的 LLM 模型 / 思考档偏好（2026-12-23 用户口径）。
 *
 * 背景：不同涉及 LLM 的功能（通用助手、配队悬浮球、配队参谋、剧本卡、对局复盘、
 * 战斗讲解、悬浮窗军师、反制解读）本质上是不同「对话」，应各自拥有模型与思考档
 * 切换入口，并记住自己的选择；旧实现所有功能共用 `aiAssistantStore.activeProfileId`，
 * 思考档只能改档案本身（对所有功能全局生效）。
 *
 * 口径：
 * - **只存客户端偏好**：`profileId` 指向服务端档案（Key 仍只在服务端加密落库，R-3），
 *   `thinkingLevel` 是请求级覆盖（`AskAssistantParams.thinkingLevel`，需服务端支持
 *   `AskRequest.thinking_level`）；不改写档案的 `thinking_level`，不跨功能互相污染；
 * - **缺省回落**：未选过 → 全局当前档案；未选思考档 → 时敏链默认 `off`（军师/深度讲解），
 *   其余跟随档案默认档位（`profile.thinkingLevel`），保持旧行为；
 * - 档案被删 / 切换账号后无效 `profileId` 自动回落（不清理记录，避免误删用户选择；
 *   同名 id 不跨账号，UUID 不冲突）。
 *
 * ✅ 符合 L1-002（存储收口 store）/ L1-012（契约枚举单一真相源）/ L1-019（缺省回落显式）
 */
import { create } from 'zustand';
import type { AiModelProfileView, AiRequestThinkingLevel } from '../api/aiAssistant';
import { safeStorage } from '../utils/safeStorage';

/** 功能 id（持久化 key；新增 LLM 功能时在此登记，勿散落字符串字面量） */
export type LlmFeatureId =
  | 'chat'
  | 'team_assistant'
  | 'team_analysis'
  | 'team_gamescript'
  | 'battle_review'
  | 'battle_advisor'
  | 'overlay_advisor'
  | 'counter_commentary';

export const LLM_FEATURE_IDS: readonly LlmFeatureId[] = [
  'chat',
  'team_assistant',
  'team_analysis',
  'team_gamescript',
  'battle_review',
  'battle_advisor',
  'overlay_advisor',
  'counter_commentary',
];

export const LLM_REQUEST_THINKING_LEVELS: readonly AiRequestThinkingLevel[] = [
  'off',
  'low',
  'medium',
  'high',
];

/** 未选思考档时的默认策略：时敏链固定 off，其余跟随档案档位 */
const DEFAULT_OFF_FEATURES: ReadonlySet<LlmFeatureId> = new Set<LlmFeatureId>([
  'battle_advisor',
  'overlay_advisor',
]);

export interface LlmFeaturePref {
  profileId?: string;
  thinkingLevel?: AiRequestThinkingLevel;
}

const STORAGE_KEY = 'loy_llm_feature_prefs_v1';

export function isLlmFeatureId(value: unknown): value is LlmFeatureId {
  return typeof value === 'string' && (LLM_FEATURE_IDS as readonly string[]).includes(value);
}

export function isLlmRequestThinkingLevel(value: unknown): value is AiRequestThinkingLevel {
  return (
    typeof value === 'string' &&
    (LLM_REQUEST_THINKING_LEVELS as readonly string[]).includes(value)
  );
}

function loadPrefs(): Record<string, LlmFeaturePref> {
  const raw = safeStorage.getItem(STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, LlmFeaturePref> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isLlmFeatureId(key)) continue;
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const row = value as Record<string, unknown>;
      const pref: LlmFeaturePref = {};
      if (typeof row.profileId === 'string' && row.profileId.trim() !== '') {
        pref.profileId = row.profileId;
      }
      if (isLlmRequestThinkingLevel(row.thinkingLevel)) {
        pref.thinkingLevel = row.thinkingLevel;
      }
      if (pref.profileId || pref.thinkingLevel) out[key] = pref;
    }
    return out;
  } catch {
    return {};
  }
}

function persist(prefs: Record<string, LlmFeaturePref>): void {
  safeStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
}

interface LlmFeaturePrefsState {
  prefs: Record<string, LlmFeaturePref>;
  setProfile: (feature: LlmFeatureId, profileId: string) => void;
  setThinkingLevel: (feature: LlmFeatureId, level: AiRequestThinkingLevel) => void;
  clearFeature: (feature: LlmFeatureId) => void;
}

export const useLlmFeaturePrefsStore = create<LlmFeaturePrefsState>()((set, get) => ({
  prefs: loadPrefs(),

  setProfile: (feature, profileId) => {
    const cur = get().prefs;
    const next = { ...cur, [feature]: { ...cur[feature], profileId } };
    persist(next);
    set({ prefs: next });
  },

  setThinkingLevel: (feature, level) => {
    const cur = get().prefs;
    const next = { ...cur, [feature]: { ...cur[feature], thinkingLevel: level } };
    persist(next);
    set({ prefs: next });
  },

  clearFeature: (feature) => {
    const next = { ...get().prefs };
    delete next[feature];
    persist(next);
    set({ prefs: next });
  },
}));

// 同源多标签页同步（storage 事件只在其他标签触发；当前标签已同步 set）。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    useLlmFeaturePrefsStore.setState({ prefs: loadPrefs() });
  });
}

export function getFeaturePref(feature: LlmFeatureId): LlmFeaturePref {
  return useLlmFeaturePrefsStore.getState().prefs[feature] ?? {};
}

/** 命令式写入（主窗管线等非 React 调用方；React 侧经 hook/组件调用） */
export function setFeatureProfile(feature: LlmFeatureId, profileId: string): void {
  useLlmFeaturePrefsStore.getState().setProfile(feature, profileId);
}

export function setFeatureThinkingLevel(
  feature: LlmFeatureId,
  level: AiRequestThinkingLevel,
): void {
  useLlmFeaturePrefsStore.getState().setThinkingLevel(feature, level);
}

/**
 * 解析功能使用的模型档案：功能自选（且仍存在）→ 全局当前档案 → 全局默认 → 列表首项 → null。
 * 纯函数（不依赖 store），供 hook / 非 React 调用方 / 单测共用。
 */
export function resolveFeatureProfile(
  profileId: string | undefined,
  profiles: readonly AiModelProfileView[],
  activeProfileId: string | null,
): AiModelProfileView | null {
  if (profileId) {
    const chosen = profiles.find((p) => p.id === profileId);
    if (chosen) return chosen;
  }
  if (activeProfileId) {
    const active = profiles.find((p) => p.id === activeProfileId);
    if (active) return active;
  }
  return profiles.find((p) => p.isDefault) ?? profiles[0] ?? null;
}

/**
 * 解析功能思考档：功能自选 → 默认策略（军师/深度讲解 `off`；其余跟随档案档位）。
 */
export function resolveFeatureThinkingLevel(
  feature: LlmFeatureId,
  pref: LlmFeaturePref | undefined,
  profile: AiModelProfileView | null,
): AiRequestThinkingLevel {
  if (pref?.thinkingLevel) return pref.thinkingLevel;
  if (DEFAULT_OFF_FEATURES.has(feature)) return 'off';
  return profile?.thinkingLevel ?? 'medium';
}
