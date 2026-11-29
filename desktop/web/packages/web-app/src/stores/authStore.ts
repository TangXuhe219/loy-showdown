/**
 * 鉴权状态管理（Zustand）
 *
 * 管理登录/登出、Token 持久化、会话恢复。
 * Token 存储于 localStorage（Web 无 secure_storage）。
 *
 * ✅ 符合 L1-004（先设计数据流再编写 UI）
 * ✅ 符合 L1-014（状态提升到全局容器）
 * ✅ 符合 L2-007（合理区分读/写订阅）
 * ✅ 符合 ADR-Web-014（剪贴板容错）
 */
import { create } from 'zustand';
import type { AuthSession, Account, Player } from '../types/api';
import { safeStorage } from '../utils/safeStorage';
import { authSync, onHostAuthTokens } from '../host/hostBridge';

// ── 类型定义 ──
export interface AuthState {
  /** 当前登录账号，null 表示未登录 */
  account: Account | null;
  /** 玩家信息（评分/段位等，登录时写入） */
  player: Player | null;
  /** 是否正在加载（恢复会话/登录中） */
  loading: boolean;
  /** 错误信息 */
  error: string | null;
  /** 测试权限（对齐 Flutter isTester：在线取账号字段，离线取 cached_is_tester 缓存兜底） */
  isTester: boolean;
  /**
   * 当前账号头像 URL（含 cache-buster 版本号，如 /api/social/avatars/u1?v=123）。
   *
   * 2026-10 头像「编辑后其他页面不生效」修复：保存头像后同步写入本字段，
   * 各页面读 store 而非各自拉取，避免旧值覆盖（L1-014 状态提升到全局容器）。
   * null = 未设置 / 未登录；与服务端 users.avatar_url 同源。
   */
  avatarUrl: string | null;

  // ── Actions ──
  setSession: (session: AuthSession) => void;
  clearSession: () => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setAccount: (account: Account | null) => void;
  /** 更新头像 URL（保存头像成功后调用；传 null 清空）。 */
  setAvatarUrl: (avatarUrl: string | null) => void;
}

// ── Token 存储键名 ──
const ACCESS_TOKEN_KEY = 'loy_web_access_token';
const REFRESH_TOKEN_KEY = 'loy_web_refresh_token';

/** isTester 离线缓存键（对齐 Flutter cached_is_tester：登录态字段到位才覆盖，登出不清除供离线兜底） */
const CACHED_IS_TESTER_KEY = 'cached_is_tester';

/** 账号变化时解析 isTester：服务端字段存在 → 写缓存并返回；缺失 → 读缓存兜底（服务端契约暂未下发 is_tester，缺口已记录） */
function resolveTester(account: Account | null): boolean {
  const flag = (account as { is_tester?: boolean } | null)?.is_tester;
  if (typeof flag === 'boolean') {
    try {
      localStorage.setItem(CACHED_IS_TESTER_KEY, flag ? '1' : '0');
    } catch {
      // 存储不可用：仅内存生效
    }
    return flag;
  }
  try {
    return localStorage.getItem(CACHED_IS_TESTER_KEY) === '1';
  } catch {
    return false;
  }
}

function readCachedTester(): boolean {
  try {
    return localStorage.getItem(CACHED_IS_TESTER_KEY) === '1';
  } catch {
    return false;
  }
}

/** 从 localStorage 读取 access token */
export function getAccessToken(): string | null {
  return safeStorage.getItem(ACCESS_TOKEN_KEY);
}

/** 从 localStorage 读取 refresh token */
export function getRefreshToken(): string | null {
  return safeStorage.getItem(REFRESH_TOKEN_KEY);
}

/** 持久化 Token 对 */
export function setTokens(access: string, refresh: string): void {
  safeStorage.setItem(ACCESS_TOKEN_KEY, access);
  safeStorage.setItem(REFRESH_TOKEN_KEY, refresh);
}

/** 清除 Token */
export function clearTokens(): void {
  safeStorage.removeItem(ACCESS_TOKEN_KEY);
  safeStorage.removeItem(REFRESH_TOKEN_KEY);
}

// ── Store ──
export const useAuthStore = create<AuthState>((set) => ({
  account: null,
  player: null,
  loading: false,
  error: null,
  isTester: readCachedTester(),
  avatarUrl: null,

  setSession: (session: AuthSession) => {
    setTokens(session.access_token, session.refresh_token);
    // Account 契约无头像字段（服务端 /auth/me 走 account_public 链，头像另行拉取），
    // 故登录/恢复会话时头像 URL 保持 null，由 ProfilePage 等按需 getMyProfile 回填 setAvatarUrl。
    set({ account: session.account, player: session.player ?? null, loading: false, error: null, isTester: resolveTester(session.account), avatarUrl: null });
    // ADR-406 根治批：薄壳登录态回写原生 AuthRepository——否则原生 sessionFlow 恒 null，
    // BetaEntitlementManager 不触发 refresh，BetaAccessGate 永远 fail-closed（悬浮球/采集
    // 等原生能力的账号门禁集体失效）。失败不影响网页版自身登录（原生门禁保持 fail-closed）。
    authSync({
      accessToken: session.access_token ?? undefined,
      refreshToken: session.refresh_token ?? undefined,
      session: JSON.stringify({ account: session.account, player: session.player ?? null }),
    });
  },

  clearSession: () => {
    clearTokens();
    // 登出不清 isTester 缓存（对齐 Flutter：保留最后已知状态供离线兜底）；头像随登录态清空
    set({ account: null, player: null, loading: false, error: null, isTester: readCachedTester(), avatarUrl: null });
    // ADR-406：登出同步清原生会话（否则原生侧残留上一账号的门禁判定）。
    authSync({ signedOut: true });
  },

  setLoading: (loading: boolean) => set({ loading }),
  setError: (error: string | null) => set({ error, loading: false }),
  setAccount: (account: Account | null) => set({ account, isTester: resolveTester(account) }),
  setAvatarUrl: (avatarUrl: string | null) => set({ avatarUrl }),
}));

// ── ADR-406 token 轮换互踩修复：原生刷新后推送回来 ──
//
// 服务端 refresh_token 轮换（用一次作废旧值）。原生刷新拿走新 token 后，web 手上的旧
// token 立刻失效、下次刷新被拒 ⇒ clearSession ⇒ 原生会话/门禁被连带清空（实机 2026-11-25
// 精确复现）。壳层经 `__LOY_HOST_AUTH_TOKENS__` 推回，这里落 localStorage，两边持同一份。
// 无壳（纯 Web）注册了也不触发。
onHostAuthTokens((accessToken, refreshToken) => {
  const current = getRefreshToken();
  safeStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  // refreshToken 为 null = 服务端未轮换，保留 web 侧原值。
  if (refreshToken) {
    safeStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
  } else if (current) {
    // 保持不变（显式读写一次让语义清楚，实际 setItem(current) 无害）
    safeStorage.setItem(REFRESH_TOKEN_KEY, current);
  }
});