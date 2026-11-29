/**
 * access_token 到期判断（纯函数，零网络 / 零 UI）。
 *
 * 背景（2026-11-28 定因）：「明明登录了，羁绊排行仍提示登录」。
 * - 服务端 access_token TTL = 15min（`core/battle-server/src/services/auth_service.rs`）；
 * - 服务端 `OptionalAuthUser` 对**过期/坏令牌按匿名处理**（200 + `preview`，不是 401），
 *   于是 axios 的 401 自动刷新永远不触发 ⇒ 页面照常渲染登录墙；
 * - 全页刷新之所以「能好」，是启动恢复 `/auth/me`（必需鉴权）撞 401，顺带把令牌换新。
 *
 * 修法在 `api/client.ts`：发请求前用本模块判断「临期即先换令牌」。
 * 本模块只解析 JWT 载荷的 `exp`（不验签、不读其它字段），无法判定一律返回「不用刷新」，
 * 交给 401 拦截器兜底（避免对非 JWT 令牌反复盲刷新）。
 *
 * ✅ 符合 L2-004（纯逻辑，可脱离平台单测）/ L1-016（到期口径单源）
 */

/** 视作「临期」的提前量（秒）：留出发请求 + 网络往返的余量。 */
export const TOKEN_REFRESH_SKEW_SECONDS = 60;

/** 解析 JWT 载荷（base64url → JSON）；非 JWT / 载荷损坏一律 null。 */
function decodePayload(token: string): Record<string, unknown> | null {
  const segment = token.split('.')[1];
  if (!segment) return null;
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    const pad = (4 - (base64.length % 4)) % 4;
    const parsed: unknown = JSON.parse(atob(base64 + '='.repeat(pad)));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 令牌到期时刻（ms）；无法判定（非 JWT / 无数字 exp）返回 null。 */
export function tokenExpiresAtMs(token: string | null | undefined): number | null {
  if (!token) return null;
  const exp = decodePayload(token)?.exp;
  return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
}

/**
 * 本次请求前是否应先换令牌（已过期 / `skewSeconds` 内到期）。
 *
 * 无法判定时返回 false（不猜）：让 401 拦截器兜底，避免对非 JWT 令牌反复盲刷新。
 */
export function accessTokenNeedsRefresh(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  skewSeconds: number = TOKEN_REFRESH_SKEW_SECONDS,
): boolean {
  const expiresAt = tokenExpiresAtMs(token);
  if (expiresAt === null) return false;
  return expiresAt - nowMs <= skewSeconds * 1000;
}
