/**
 * 功能级 LLM 模型 / 思考档 React hook（各功能选择器与请求参数单一取数口）。
 *
 * 返回（全部响应式）：
 * - `profiles` / `profile` / `profileId`：按功能偏好解析出的模型档案（`followActiveProfile`
 *   缺省 false；通用助手传 true 跟随会话绑定）；
 * - `thinkingLevel`：功能偏好覆盖 → 默认策略（军师链 off / 其余跟随档案）；
 * - `setProfile` / `setThinkingLevel`：写入按功能持久化偏好（不改档案本身）；
 * - `profilesLoading` / `profilesError` / `profilesLoaded` / `loadProfiles`：供空/错态。
 *
 * 档案预载：App 启动已全局拉取一次；本 hook 仅在「从未拉取且已登录」时兜底拉一次
 * （local 模式等禁止网络的功能传 `autoLoad:false`，由调用方自行门控）。
 */
import { useEffect, useMemo, useRef } from 'react';
import type { AiModelProfileView, AiRequestThinkingLevel } from '../../api/aiAssistant';
import { getAccessToken } from '../../stores/authStore';
import { selectActiveProfile, useAiAssistantStore } from '../../stores/aiAssistantStore';
import {
  useLlmFeaturePrefsStore,
  type LlmFeatureId,
} from '../../stores/llmFeaturePrefsStore';
import { resolveFeatureLlmFromState, type FeatureLlmResolveOptions } from '../../stores/llmFeatureSelection';

export interface FeatureLlmSelection {
  profiles: AiModelProfileView[];
  profile: AiModelProfileView | null;
  profileId: string | null;
  thinkingLevel: AiRequestThinkingLevel;
  profilesLoading: boolean;
  profilesError: boolean;
  loadProfiles: () => Promise<void>;
  setProfile: (profileId: string) => void;
  setThinkingLevel: (level: AiRequestThinkingLevel) => void;
}

export interface UseFeatureLlmOptions extends FeatureLlmResolveOptions {
  /** 缺省 true；`false` = 不在 mount 时兜底拉档案（local 零网络链必须关闭）。 */
  autoLoad?: boolean;
}

export function useFeatureLlm(
  feature: LlmFeatureId,
  opts: UseFeatureLlmOptions = {},
): FeatureLlmSelection {
  const profiles = useAiAssistantStore((s) => s.profiles);
  const activeProfileId = useAiAssistantStore((s) => s.activeProfileId);
  const profilesLoading = useAiAssistantStore((s) => s.profilesLoading);
  const profilesError = useAiAssistantStore((s) => s.profilesError);
  const loadProfiles = useAiAssistantStore((s) => s.loadProfiles);
  const pref = useLlmFeaturePrefsStore((s) => s.prefs[feature]);
  const setPrefProfile = useLlmFeaturePrefsStore((s) => s.setProfile);
  const setPrefThinking = useLlmFeaturePrefsStore((s) => s.setThinkingLevel);

  const followActiveProfile = opts.followActiveProfile === true;
  const autoLoad = opts.autoLoad !== false;
  const autoLoadTried = useRef(false);

  useEffect(() => {
    if (!autoLoad || autoLoadTried.current) return;
    if (profiles.length > 0 || profilesLoading || profilesError) return;
    if (!getAccessToken()) return;
    autoLoadTried.current = true;
    void loadProfiles();
  }, [autoLoad, profiles.length, profilesLoading, profilesError, loadProfiles]);

  const resolved = useMemo(() => {
    // 直接对当前 state 形状计算，避免把 pref 变更漏在 memo 依赖外。
    // 注意：followActiveProfile 时用 selectActiveProfile（与 store 会话绑定语义一致）。
    const stateLike = { profiles, activeProfileId } as Parameters<typeof resolveFeatureLlmFromState>[1];
    if (followActiveProfile) {
      const profile = selectActiveProfile(stateLike as Parameters<typeof selectActiveProfile>[0]);
      return {
        profile,
        profileId: profile?.id ?? null,
        thinkingLevel: resolveFeatureLlmFromState(feature, stateLike, { followActiveProfile: true })
          .thinkingLevel,
      };
    }
    // pref 参与依赖（resolveFeatureLlmFromState 内部读 store；这里显式列出以防 memo 陈旧）
    void pref;
    return resolveFeatureLlmFromState(feature, stateLike, { followActiveProfile: false });
  }, [feature, profiles, activeProfileId, pref, followActiveProfile]);

  const setProfile = (profileId: string) => {
    if (followActiveProfile) {
      void useAiAssistantStore
        .getState()
        .selectProfile(profileId)
        .catch(() => {
          /* 由页面 toast / 历史错误态承载（与旧页面行为一致） */
        });
      return;
    }
    setPrefProfile(feature, profileId);
  };

  return {
    profiles,
    profile: resolved.profile,
    profileId: resolved.profileId,
    thinkingLevel: resolved.thinkingLevel,
    profilesLoading,
    profilesError,
    loadProfiles,
    setProfile,
    setThinkingLevel: (level: AiRequestThinkingLevel) => setPrefThinking(feature, level),
  };
}
