/**
 * 工具页入口顺序状态（ADR-386）
 *
 * 实际实现效果：
 * - `customOrder`：用户自定义顺序（null = 未自定义），本地 `localStorage` 即写即生效；
 * - `remoteOrder`：服务端按全服热度算出的默认顺序，本地缓存 24h（失败/无数据 → null → 基线）；
 * - 登录后 boot 与账号级偏好做**按键时间戳 LWW**：只同步 `tools_hub_order` 自己，
 *   不依赖整份 preferences 的 updated_at（其他偏好写入不会误覆盖顺序）；
 * - 网络推送做 600ms 防抖（拖动过程连续换位只发一次），失败静默（本地已是真相）。
 *
 * ✅ 符合 L1-014（状态提升）、L1-019（失败显式回退基线，不臆造）、L2-018（复用 safeStorage）
 */
import { create } from 'zustand';
import { safeStorage } from '../utils/safeStorage';
import { sanitizeToolsHubOrder } from '../core/toolsHubOrder';
import { settingsApi } from '../api/settings';
import { toolsHubApi } from '../api/toolsHub';
import type { ToolsHubEntryId } from '../config/toolsHub.generated';

const CUSTOM_KEY = 'loy_web_tools_hub_order';
const CUSTOM_TS_KEY = 'loy_web_tools_hub_order_ts';
const REMOTE_KEY = 'loy_web_tools_hub_remote_order';
const REMOTE_TS_KEY = 'loy_web_tools_hub_remote_ts';
/** 推荐顺序本地缓存 24h（服务端本身 10 分钟缓存，日更足够） */
const REMOTE_TTL_MS = 24 * 60 * 60 * 1000;
/** 网络推送防抖：拖动中连续换位只发最后一次 */
const PUSH_DEBOUNCE_MS = 600;

function readStoredOrder(key: string): ToolsHubEntryId[] | null {
  try {
    const raw = safeStorage.getItem(key);
    return raw ? sanitizeToolsHubOrder(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function readStoredTs(key: string): number {
  const raw = safeStorage.getItem(key);
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) ? n : 0;
}

let pushTimer: number | null = null;

function schedulePush(order: ToolsHubEntryId[] | null): void {
  if (typeof window === 'undefined') return;
  if (pushTimer != null) window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => {
    pushTimer = null;
    void settingsApi
      .patchUiPreferences({
        tools_hub_order: order,
        tools_hub_order_ts: Date.now(),
      })
      .catch(() => {
        // 未登录 / 离线：静默；本地已是真相，下次 boot 兜底对齐
      });
  }, PUSH_DEBOUNCE_MS);
}

interface ToolsHubOrderState {
  customOrder: ToolsHubEntryId[] | null;
  remoteOrder: ToolsHubEntryId[] | null;
  /** 设置 / 清除自定义顺序（null = 恢复默认）；本地立即生效 + 防抖云推送 */
  setCustomOrder: (order: ToolsHubEntryId[] | null) => void;
  /** 拉取服务端推荐顺序（24h 本地缓存；force 忽略缓存） */
  loadRecommendedOrder: (force?: boolean) => Promise<void>;
  /** 登录后与账号级偏好做按键 LWW 合并 */
  syncOnBoot: () => Promise<void>;
}

export const useToolsHubOrderStore = create<ToolsHubOrderState>((set, get) => ({
  customOrder: readStoredOrder(CUSTOM_KEY),
  remoteOrder: null,

  setCustomOrder: (order) => {
    const next = order && order.length > 0 ? order : null;
    const ts = Date.now();
    if (next) {
      safeStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
      safeStorage.setItem(CUSTOM_TS_KEY, String(ts));
      set({ customOrder: next });
    } else {
      // 只清自定义；服务端推荐序（REMOTE_*）是「默认」本身，保留不删
      safeStorage.removeItem(CUSTOM_KEY);
      safeStorage.removeItem(CUSTOM_TS_KEY);
      set({ customOrder: null });
    }
    schedulePush(next);
  },

  loadRecommendedOrder: async (force = false) => {
    if (!force) {
      const cached = readStoredOrder(REMOTE_KEY);
      const cachedTs = readStoredTs(REMOTE_TS_KEY);
      if (cached && Date.now() - cachedTs < REMOTE_TTL_MS) {
        set({ remoteOrder: cached });
        return;
      }
    }
    try {
      const res = await toolsHubApi.getOrder();
      const order = sanitizeToolsHubOrder(res.order);
      if (order) {
        safeStorage.setItem(REMOTE_KEY, JSON.stringify(order));
        safeStorage.setItem(REMOTE_TS_KEY, String(Date.now()));
        set({ remoteOrder: order });
      }
    } catch {
      // 未部署 / 离线：保持 null → 页面回退静态基线
    }
  },

  syncOnBoot: async () => {
    let remote;
    try {
      remote = await settingsApi.getUiPreferences();
    } catch {
      return; // 未登录 / 离线
    }
    const prefs = remote.preferences ?? {};
    const remoteOrder = sanitizeToolsHubOrder(prefs.tools_hub_order);
    const rawTs = prefs.tools_hub_order_ts;
    const remoteTs = typeof rawTs === 'number' ? rawTs : Number(rawTs) || 0;
    const localOrder = get().customOrder;
    const localTs = readStoredTs(CUSTOM_TS_KEY);

    const applyRemote = (order: ToolsHubEntryId[], ts: number) => {
      safeStorage.setItem(CUSTOM_KEY, JSON.stringify(order));
      safeStorage.setItem(CUSTOM_TS_KEY, String(ts));
      set({ customOrder: order });
    };

    if (remoteOrder) {
      if (!localOrder) {
        applyRemote(remoteOrder, remoteTs);
        return;
      }
      if (remoteTs > localTs) {
        applyRemote(remoteOrder, remoteTs);
        return;
      }
      if (localTs > remoteTs) schedulePush(localOrder);
      return;
    }
    // 远端没有顺序：区分「从未设置」与「在另一端恢复过默认」——
    // 后者带更新的 tools_hub_order_ts，必须清掉本机旧自定义，不能反推回去。
    if (localOrder) {
      if (remoteTs > localTs) {
        safeStorage.removeItem(CUSTOM_KEY);
        safeStorage.removeItem(CUSTOM_TS_KEY);
        set({ customOrder: null });
        return;
      }
      schedulePush(localOrder);
    }
  },
}));
