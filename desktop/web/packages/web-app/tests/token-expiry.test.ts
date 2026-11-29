/**
 * access_token 到期判断单测（2026-11-28「已登录仍提示登录」修复）。
 *
 * 覆盖（改口径先改这里）：
 * - `tokenExpiresAtMs`：正常 JWT（base64url 无填充）/ 非 JWT / 缺 exp / exp 非数字；
 * - `accessTokenNeedsRefresh`：已过期、60s 内到期（含边界）、尚早、无法判定不刷新。
 *
 * ✅ 符合 L2-004（纯逻辑，零网络/零 UI）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TOKEN_REFRESH_SKEW_SECONDS,
  accessTokenNeedsRefresh,
  tokenExpiresAtMs,
} from '../src/utils/tokenExpiry.ts';

/** base64url（去掉 '=' 填充，模拟服务端签发形态）。 */
function b64url(text: string): string {
  return Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fakeJwt(payload: Record<string, unknown>): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  return `${header}.${b64url(JSON.stringify(payload))}.signature`;
}

const NOW_MS = 1_700_000_000_000;
const NOW_SEC = NOW_MS / 1000;

test('tokenExpiresAtMs：解析 JWT exp（秒 → 毫秒）', () => {
  assert.equal(tokenExpiresAtMs(fakeJwt({ exp: NOW_SEC + 900 })), (NOW_SEC + 900) * 1000);
});

test('tokenExpiresAtMs：非 JWT / 载荷损坏 / 缺 exp / exp 非数字 → null', () => {
  assert.equal(tokenExpiresAtMs(null), null);
  assert.equal(tokenExpiresAtMs(undefined), null);
  assert.equal(tokenExpiresAtMs(''), null);
  assert.equal(tokenExpiresAtMs('opaque-native-token'), null);
  assert.equal(tokenExpiresAtMs('a.b.c'), null); // 第二段不是合法 base64 JSON
  assert.equal(tokenExpiresAtMs(fakeJwt({ sub: 'u1' })), null);
  assert.equal(tokenExpiresAtMs(fakeJwt({ exp: '1700000900' })), null);
  assert.equal(tokenExpiresAtMs(fakeJwt({ exp: Number.NaN })), null);
});

test('accessTokenNeedsRefresh：已过期 / 临期即刷新', () => {
  const skew = TOKEN_REFRESH_SKEW_SECONDS;
  // 已过期 1 分钟
  assert.equal(accessTokenNeedsRefresh(fakeJwt({ exp: NOW_SEC - 60 }), NOW_MS), true);
  // 恰好剩余 skew 秒：边界算临期（保证请求发出后不会中途过期）
  assert.equal(accessTokenNeedsRefresh(fakeJwt({ exp: NOW_SEC + skew }), NOW_MS), true);
  // 比 skew 多 1 秒：仍可用
  assert.equal(accessTokenNeedsRefresh(fakeJwt({ exp: NOW_SEC + skew + 1 }), NOW_MS), false);
  // 还有 10 分钟：正常
  assert.equal(accessTokenNeedsRefresh(fakeJwt({ exp: NOW_SEC + 600 }), NOW_MS), false);
});

test('accessTokenNeedsRefresh：无法判定一律 false（交给 401 拦截器兜底）', () => {
  assert.equal(accessTokenNeedsRefresh(null, NOW_MS), false);
  assert.equal(accessTokenNeedsRefresh('opaque-native-token', NOW_MS), false);
  assert.equal(accessTokenNeedsRefresh(fakeJwt({ sub: 'u1' }), NOW_MS), false);
});

test('accessTokenNeedsRefresh：skew 可参数化（默认 60s）', () => {
  assert.equal(TOKEN_REFRESH_SKEW_SECONDS, 60);
  const token = fakeJwt({ exp: NOW_SEC + 120 });
  assert.equal(accessTokenNeedsRefresh(token, NOW_MS, 120), true);
  assert.equal(accessTokenNeedsRefresh(token, NOW_MS, 30), false);
});
