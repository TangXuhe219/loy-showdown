/**
 * 隐私政策同意状态（ADR-027 + 2026-12-25 政策 v2 重同意）
 *
 * 契约：用户同意隐私政策 → 默认上传对局数据（stats/turns + 对局决策数据/对局总结，受上传总开关控制）；
 * 撤回 → 停止上传。
 * 政策版本：本地缓存记录 `policy_version`；服务端已同意但本地版本落后（或旧缓存无版本）⇒
 * `needsReconsent=true`，全局 PrivacyPolicyReconsentGate 展示更新后全文并重新征得同意。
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

/** 当前隐私政策版本/生效日期（2026-12-25 v2：新增第十二节决策数据/补全/反馈，修订第七/十一条） */
export const PRIVACY_POLICY_VERSION = '2026-12-25-v2';
export const PRIVACY_POLICY_EFFECTIVE_DATE = '2026-12-25';

/** 缓存形状：{ consented, consented_at, policy_version }（仅作离线兜底展示） */
interface ConsentCache {
  consented: boolean;
  consented_at: string | null;
  policy_version?: string | null;
}

function loadCache(): ConsentCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as ConsentCache) : null;
  } catch {
    return null;
  }
}

function saveCache(cache: ConsentCache): void {
  safeStorage.setItem(CACHE_KEY, JSON.stringify(cache));
}

export interface PrivacyConsentState {
  /** 是否已加载（避免首次渲染误判为未同意） */
  loaded: boolean;
  consented: boolean;
  consented_at: string | null;
  /** 本地记录的已同意政策版本（旧缓存无此字段 = null） */
  policyVersion: string | null;
  /** 已同意但政策版本落后 ⇒ 需要展示全文重新同意 */
  needsReconsent: boolean;
  /** 拉取服务端同意状态（仅登录时；失败用本地缓存兜底） */
  fetchConsent: () => Promise<void>;
  /** 同意 / 撤回（false 撤回）；服务端失败抛错由调用方提示 */
  setConsent: (consented: boolean) => Promise<void>;
  /** 注册等已在入口明确勾选同意当前版本政策时，仅本地记录版本（不再额外 PUT） */
  recordLocalPolicyAcceptance: () => void;
}

export const usePrivacyConsentStore = create<PrivacyConsentState>((set) => ({
  loaded: false,
  consented: false,
  consented_at: null,
  policyVersion: null,
  needsReconsent: false,

  fetchConsent: async () => {
    const cache = loadCache();
    const cachedVersion = cache?.policy_version ?? null;
    // 未登录：用本地缓存兜底（不置 loaded，避免误导为服务端权威）。
    if (!getAccessToken()) {
      if (cache) {
        set({
          consented: cache.consented,
          consented_at: cache.consented_at,
          loaded: true,
          policyVersion: cachedVersion,
          needsReconsent: cache.consented && cachedVersion !== PRIVACY_POLICY_VERSION,
        });
      }
      return;
    }
    try {
      const { settingsApi } = await import('../api/settings');
      const res = await settingsApi.getPrivacyConsent();
      set({
        consented: res.consented,
        consented_at: res.consented_at,
        loaded: true,
        policyVersion: cachedVersion,
        needsReconsent: res.consented && cachedVersion !== PRIVACY_POLICY_VERSION,
      });
      saveCache({
        consented: res.consented,
        consented_at: res.consented_at,
        policy_version: cachedVersion,
      });
    } catch {
      // 拉取失败（网络/401）：用缓存兜底；上传前服务端 403 仍是最终闸门。
      if (cache) {
        set({
          consented: cache.consented,
          consented_at: cache.consented_at,
          loaded: true,
          policyVersion: cachedVersion,
          needsReconsent: cache.consented && cachedVersion !== PRIVACY_POLICY_VERSION,
        });
      }
    }
  },

  setConsent: async (consented) => {
    const { settingsApi } = await import('../api/settings');
    const res = await settingsApi.updatePrivacyConsent(consented);
    const version = consented ? PRIVACY_POLICY_VERSION : null;
    set({
      consented: res.consented,
      consented_at: res.consented_at,
      loaded: true,
      policyVersion: version,
      needsReconsent: false,
    });
    saveCache({
      consented: res.consented,
      consented_at: res.consented_at,
      policy_version: version,
    });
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

  recordLocalPolicyAcceptance: () => {
    const cache = loadCache();
    const consented = cache?.consented ?? true;
    const consentedAt = cache?.consented_at ?? new Date().toISOString();
    saveCache({ consented, consented_at: consentedAt, policy_version: PRIVACY_POLICY_VERSION });
    set({ policyVersion: PRIVACY_POLICY_VERSION, needsReconsent: false });
  },
}));
