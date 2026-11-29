/**
 * 隐私政策同意状态（ADR-027）
 *
 * 契约：用户同意隐私政策 → 默认上传对局数据（stats/turns）；撤回 → 停止上传。
 * 无显式开关；设置页提供「隐私政策」入口查看/撤回。
 *
 * 状态来源：
 * - 服务端 users.privacy_consent_at（GET /settings/privacy-consent，权威）
 * - 本地缓存 localStorage（未登录/加载失败时用缓存兜底；上传前仍以服务端 403 为准）
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L1-005（UI 经状态容器取数）
 */
import { create } from 'zustand';
import { getAccessToken } from './authStore';
import { safeStorage } from '../utils/safeStorage';

const CACHE_KEY = 'loy_web_privacy_consent';

/** 缓存形状：{ consented, consented_at }（仅作离线兜底展示） */
interface ConsentCache {
  consented: boolean;
  consented_at: string | null;
}

function loadCache(): ConsentCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as ConsentCache) : null;
  } catch {
    return null;
  }
}

export interface PrivacyConsentState {
  /** 是否已加载（避免首次渲染误判为未同意） */
  loaded: boolean;
  consented: boolean;
  consented_at: string | null;
  /** 拉取服务端同意状态（仅登录时；失败用本地缓存兜底） */
  fetchConsent: () => Promise<void>;
  /** 同意 / 撤回（false 撤回）；服务端失败抛错由调用方提示 */
  setConsent: (consented: boolean) => Promise<void>;
}

export const usePrivacyConsentStore = create<PrivacyConsentState>((set) => ({
  loaded: false,
  consented: false,
  consented_at: null,

  fetchConsent: async () => {
    const cache = loadCache();
    // 未登录：用本地缓存兜底（不置 loaded，避免误导为服务端权威）。
    if (!getAccessToken()) {
      if (cache) set({ consented: cache.consented, consented_at: cache.consented_at, loaded: true });
      return;
    }
    try {
      const { settingsApi } = await import('../api/settings');
      const res = await settingsApi.getPrivacyConsent();
      set({ consented: res.consented, consented_at: res.consented_at, loaded: true });
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ consented: res.consented, consented_at: res.consented_at }),
      );
    } catch {
      // 拉取失败（网络/401）：用缓存兜底；上传前服务端 403 仍是最终闸门。
      if (cache) set({ consented: cache.consented, consented_at: cache.consented_at, loaded: true });
    }
  },

  setConsent: async (consented) => {
    const { settingsApi } = await import('../api/settings');
    const res = await settingsApi.updatePrivacyConsent(consented);
    set({ consented: res.consented, consented_at: res.consented_at, loaded: true });
    safeStorage.setItem(CACHE_KEY, JSON.stringify({ consented: res.consented, consented_at: res.consented_at }));
    // 同意状态变化后，立即重试积压队列（撤回则暂停）。
    if (consented) {
      const { processUploadQueue } = await import('../core/battleUploader');
      void processUploadQueue();
    }
    // ADR-048 AD-5 / §六 Q1：埋点队列随同意状态联动——同意则起算上报起点（**不补传**同意前
    // 入队的事件），撤回则整队清空（不持有未授权数据）。埋点与对局上传是两条独立链路，
    // 故不复用上方 battleUploader 的分支。
    const { onConsentChanged } = await import('../service/eventTracker');
    await onConsentChanged(consented);
  },
}));
