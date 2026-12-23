/**
 * 功能级 LLM 选择解析（纯逻辑，不依赖 React；供异步请求处理器与 hook 共用）。
 *
 * ✅ 符合 L1-003（业务规则不在 UI）/ L1-016（解析只此一处）/ L2-004（可独立单测）
 */
import type { AiModelProfileView, AiRequestThinkingLevel } from '../api/aiAssistant';
import { selectActiveProfile, useAiAssistantStore, type AiAssistantState } from './aiAssistantStore';
import {
  getFeaturePref,
  resolveFeatureProfile,
  resolveFeatureThinkingLevel,
  type LlmFeatureId,
} from './llmFeaturePrefsStore';

export interface ResolvedFeatureLlm {
  profile: AiModelProfileView | null;
  profileId: string | null;
  thinkingLevel: AiRequestThinkingLevel;
}

export interface FeatureLlmResolveOptions {
  /**
   * true = 模型档案跟随 `aiAssistantStore.activeProfileId`（通用助手会话绑定语义）；
   * false/缺省 = 用功能自选偏好（feature pref），无则回落全局当前/默认档案。
   */
  followActiveProfile?: boolean;
}

export function resolveFeatureLlmFromState(
  feature: LlmFeatureId,
  state: Pick<AiAssistantState, 'profiles' | 'activeProfileId'>,
  opts: FeatureLlmResolveOptions = {},
): ResolvedFeatureLlm {
  const pref = getFeaturePref(feature);
  const profile = opts.followActiveProfile
    ? selectActiveProfile(state as AiAssistantState)
    : resolveFeatureProfile(pref.profileId, state.profiles, state.activeProfileId);
  return {
    profile,
    profileId: profile?.id ?? null,
    thinkingLevel: resolveFeatureThinkingLevel(feature, pref, profile),
  };
}

/** 命令式读取（异步回调里避免拿到过期闭包） */
export function readFeatureLlm(
  feature: LlmFeatureId,
  opts: FeatureLlmResolveOptions = {},
): ResolvedFeatureLlm {
  return resolveFeatureLlmFromState(feature, useAiAssistantStore.getState(), opts);
}
