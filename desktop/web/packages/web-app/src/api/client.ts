/**
 * API 客户端（axios 实例）
 *
 * 提供统一的 HTTP 客户端，含 401 自动刷新拦截器。
 * 对齐 loy_admin_web 的 client.ts 模式。
 *
 * ✅ 符合 L1-002（API 层收口于 services/api）
 * ✅ 符合 L1-005（UI 不直接调用 API）
 * ✅ 符合 ADR-Web-014（401 自动刷新）
 */
import axios from 'axios';
import { applyDesktopGate } from './desktopGate';
import type { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { getAccessToken, getRefreshToken, setTokens, useAuthStore } from '../stores/authStore';
import { authSync } from '../host/hostBridge';
import { noteApiError } from '../service/apiErrorTracker';
import { accessTokenNeedsRefresh } from '../utils/tokenExpiry';

// ── 扩展请求配置类型（标记重试请求 + 请求起始时刻） ──
interface RetryConfig extends InternalAxiosRequestConfig {
  _isRetry?: boolean;
  /** 请求发起时刻（ms）：响应拦截器据此算 latency_ms（ADR-203 D8 api_error）。 */
  _startedAt?: number;
}

// ── 刷新状态 ──
let isRefreshing = false;
let pendingQueue: Array<{
  resolve: (token: string) => void;
  reject: (err: unknown) => void;
}> = [];

/** 主动预刷新超时（ms）：换令牌卡住不能连带冻住业务请求，超时先按旧令牌发。 */
const PROACTIVE_REFRESH_TIMEOUT_MS = 10_000;
/** 主动预刷新失败后的冷却（ms）：refresh_token 用一次即作废，连续盲刷新只会把会话撞没。 */
const PROACTIVE_REFRESH_COOLDOWN_MS = 60_000;
let proactiveCooldownUntil = 0;

/**
 * 令牌轮换（**单飞**）。
 *
 * `refresh_token` 服务端一次性有效：并发的两次刷新必有一方被拒（ADR-406 实机复现）。
 * 因此 401 拦截器 / 发请求前的主动预刷新 / SSE 通道（`refreshAccessToken`）统一走这里，
 * 同一时刻只有一个刷新在飞，其余调用复用同一个 Promise。
 */
let refreshInFlight: Promise<string> | null = null;

function rotateTokens(): Promise<string> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const refreshToken = getRefreshToken();
      if (!refreshToken) throw new Error('No refresh token');
      // 用裸 axios 请求刷新（避免拦截器死循环）
      const doRefresh = () => axios.post('/api/auth/refresh', { refresh_token: refreshToken });
      let response;
      try {
        response = await doRefresh();
      } catch {
        // 会话AG：刷新失败先重试一次，软化瞬时网络抖动导致的误登出（15min token 循环掉登缓解）
        response = await doRefresh();
      }
      const { access_token, refresh_token } = response.data;
      setTokens(access_token, refresh_token);
      // ADR-406 token 轮换互踩修复：web 刷新后把新 token 推回原生（token-only 模式，
      // 不动会话快照）。否则原生下次 401 刷新拿的是**旧 refresh_token**（已被 web 的
      // 刷新作废）⇒ 原生刷新被拒 ⇒ clearSessionForExpiry ⇒ 原生会话/门禁被连带清空。
      authSync({ accessToken: access_token, refreshToken: refresh_token });
      return access_token as string;
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

/** 认证端点（登录/注册/刷新等）不参与主动预刷新：失败语义由各自页面处理。 */
function isAuthEndpoint(url: string | undefined): boolean {
  return !!url && /(^|\/)auth\//.test(url);
}

/** 取请求头里实际携带的令牌（用于判断「令牌已被别的通道换新」）。 */
function bearerOf(header: unknown): string | null {
  return typeof header === 'string' ? header.replace(/^Bearer\s+/i, '') : null;
}

/**
 * 发请求前的主动预刷新（2026-11-28「已登录仍提示登录」修复）。
 *
 * 令牌已过期 / 60s 内到期 → 先换令牌再发。否则请求会带着过期令牌打到
 * `OptionalAuthUser` 读面（羁绊排行 `/game-rank/*`、广场、文章点赞态等），
 * 被服务端**静默按匿名**处理（200 + `preview`，不返回 401）——401 刷新永不触发，
 * 页面就一边显示已登录、一边渲染登录墙。
 *
 * 失败不阻断：冷却 60s 内不再重试，本次仍按旧令牌发（页面各自呈现匿名/错误态）。
 */
async function ensureFreshAccessToken(current: string): Promise<string> {
  if (Date.now() < proactiveCooldownUntil) return current;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('refresh timeout')), PROACTIVE_REFRESH_TIMEOUT_MS);
    });
    const fresh = await Promise.race([rotateTokens(), timeout]);
    // 新令牌按本机时钟仍判临期 ⇒ 本机时间与服务端偏差过大，再刷也只会连环轮换：
    // 进冷却，本次照发（服务端若接受就正常，不接受则 401 路径兜底）。
    if (fresh !== current && accessTokenNeedsRefresh(fresh)) {
      proactiveCooldownUntil = Date.now() + PROACTIVE_REFRESH_COOLDOWN_MS;
    }
    return fresh;
  } catch {
    proactiveCooldownUntil = Date.now() + PROACTIVE_REFRESH_COOLDOWN_MS;
    return current;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 会话过期事件：401 刷新彻底失败后广播，App 根监听并弹 toast（对齐参考端「业务层引导重登」） */
export const SESSION_EXPIRED_EVENT = 'loy:web-session-expired';

// ── axios 实例 ──
const client = axios.create({
  baseURL: '/api',
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' },
});
// 桌面壳网关接管（baseURL/adapter 回填；Web 构建下空操作）
applyDesktopGate(client);

// ── 请求拦截器：注入 access_token（临期先换令牌） ──
client.interceptors.request.use(async (config: RetryConfig) => {
  // 请求起始时刻（供 api_error 埋点算 latency；失败路径才读，正常请求无副作用）。
  config._startedAt = Date.now();
  let token = getAccessToken();
  // 主动预刷新：仅业务请求 + 非 401 重试（重试请求刚换过令牌，不必再判）。
  // 依据见 ensureFreshAccessToken：过期令牌打到 OptionalAuthUser 读面会被静默当匿名。
  if (token && !config._isRetry && !isAuthEndpoint(config.url) && accessTokenNeedsRefresh(token)) {
    token = await ensureFreshAccessToken(token);
  }
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  // 2026-10-25 Beta 硬闸：桌面客户端声明运行端（服务端按端收窄 entitlement；
  // Web 浏览器不声明 = 不区分端，避免把网页当客户端放行/拦截）。
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && config.headers) {
    config.headers['X-Client-Platform'] = 'windows';
  }
  return config;
});

// ── 响应拦截器：401 自动刷新 ──
client.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as RetryConfig | undefined;
    // ADR-203 D8：记录端上感知的接口失败（只记 5xx / 网络层，自带 60s 节流与自激排除）。
    // 放在 401 分支之前是为了「刷新成功也算一次失败」——但 401 被 shouldReport 过滤，不影响。
    noteApiError({
      method: originalRequest?.method,
      url: originalRequest?.url,
      status: error.response?.status,
      latencyMs:
        originalRequest?._startedAt !== undefined
          ? Date.now() - originalRequest._startedAt
          : undefined,
      timeout: error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT',
    });
    if (!originalRequest) return Promise.reject(error);

    // 非 401 或已是重试请求 → 直接拒绝
    if (error.response?.status !== 401 || originalRequest._isRetry) {
      return Promise.reject(error);
    }

    // 标记为重试请求
    originalRequest._isRetry = true;

    // 令牌已被别的通道换新（主动预刷新 / 原生 __LOY_HOST_AUTH_TOKENS__ 推送）：
    // 直接带新令牌重试，避免再用新 refresh_token 轮换一次（多余轮换会加大与原生互踩的概率）。
    const currentToken = getAccessToken();
    const usedToken = bearerOf(originalRequest.headers?.Authorization);
    if (
      currentToken &&
      usedToken &&
      currentToken !== usedToken &&
      !accessTokenNeedsRefresh(currentToken)
    ) {
      if (originalRequest.headers) {
        originalRequest.headers.Authorization = `Bearer ${currentToken}`;
      }
      return client(originalRequest);
    }

    if (isRefreshing) {
      // 正在刷新中 → 加入等待队列
      return new Promise<string>((resolve, reject) => {
        pendingQueue.push({ resolve, reject });
      }).then((token) => {
        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${token}`;
        }
        return client(originalRequest);
      });
    }

    isRefreshing = true;

    try {
      // 单飞轮换（与主动预刷新 / SSE 通道共用，见 rotateTokens）
      const access_token = await rotateTokens();

      // 处理等待队列
      pendingQueue.forEach((p) => p.resolve(access_token));
      pendingQueue = [];

      // 重试原请求
      if (originalRequest.headers) {
        originalRequest.headers.Authorization = `Bearer ${access_token}`;
      }
      return client(originalRequest);
    } catch (refreshError) {
      // 刷新失败语义分流（AN，对齐参考端 auth_session.dart:183-197）：
      // - 网络层失败（error.response 为空：超时/断网/DNS）→ 保留本地 token 仅静默不登出，
      //   下个 401 再触发重试（弱网/网络未就绪时误清登录态根因，AG 一次重试的进一步根治）
      // - 认证失效（服务端明确拒绝：401/invalid_grant 等 response 非空）→ 清会话登出。
      // 清会话时不做 location.href 硬跳转——那会打断进行中的对局/房间/匹配（W15 15min token 循环掉登根因）。
      const authInvalid = Boolean((refreshError as AxiosError | undefined)?.response);
      // ADR-406 残余竞态修复（2026-11-25）：401 可能是原生已先一步轮换（服务端
      // refresh_token 轮换无宽限期，并发刷新必有一方被拒）。等 3s 看 onHostAuthTokens
      // 是否送来新 token（原生 doRefresh 成功后经 __LOY_HOST_AUTH_TOKENS__ 推回）；
      // 有则会话保持并重试，无则确认失效再清。与原生 doRefresh 的 3s 等待对称。
      if (authInvalid && getRefreshToken()) {
        const prevRefresh = getRefreshToken();
        await new Promise((r) => setTimeout(r, 3000));
        const curRefresh = getRefreshToken();
        if (curRefresh && curRefresh !== prevRefresh) {
          // 原生已轮换并推送新 token——会话保持，队列与原请求全部用新 token 重试
          const newAccess = getAccessToken();
          pendingQueue.forEach((p) => p.resolve(newAccess!));
          pendingQueue = [];
          if (originalRequest.headers) {
            originalRequest.headers.Authorization = `Bearer ${newAccess}`;
          }
          return client(originalRequest);
        }
      }
      pendingQueue.forEach((p) => p.reject(refreshError));
      pendingQueue = [];
      if (authInvalid && getRefreshToken()) {
        // 曾有会话才视为「会话过期」（登录页密码错误等 401 不清态不弹提示）
        useAuthStore.getState().clearSession();
        window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
      }
      return Promise.reject(refreshError);
    } finally {
      isRefreshing = false;
    }
  },
);

/**
 * 刷新 access_token（供**非 axios 通道**复用，当前唯一调用方：AI 助手 SSE 的 `fetch` 流）。
 *
 * 与上方响应拦截器**同源**：同一个 `rotateTokens`（单飞轮换 + `setTokens` 落点 + ADR-406
 * 回写原生 + 「失败再试一次」软化瞬时网络抖动）、同样的失败语义分流（服务端明确拒绝才清会话 +
 * 广播 `SESSION_EXPIRED_EVENT`，网络层失败保留本地 token）。
 *
 * 2026-11-28：轮换本体上收到 `rotateTokens` 单飞——SSE 与 axios（含主动预刷新）并发时
 * 只能有一方去轮换，否则一方必因 refresh_token 一次性而失败，误清会话。
 */
export async function refreshAccessToken(): Promise<string> {
  try {
    return await rotateTokens();
  } catch (refreshError) {
    const authInvalid = Boolean((refreshError as AxiosError | undefined)?.response);
    // ADR-406 残余竞态修复：同拦截器 catch——401 可能是原生已先一步轮换，等 3s 再判死。
    if (authInvalid && getRefreshToken()) {
      const prevRefresh = getRefreshToken();
      await new Promise((r) => setTimeout(r, 3000));
      const curRefresh = getRefreshToken();
      if (curRefresh && curRefresh !== prevRefresh) {
        return getAccessToken()!;
      }
      useAuthStore.getState().clearSession();
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
    }
    throw refreshError;
  }
}

export default client;