/**
 * axios 客户端鉴权链路单测（2026-11-28「已登录仍提示登录」修复的回归闸）。
 *
 * 背景：服务端 access_token TTL = 15min，且 `OptionalAuthUser` 读面对**过期令牌静默按匿名**
 * 返回 200（羁绊排行 `/game-rank/*` 的 `preview`），401 自动刷新永远不触发 ⇒ 登录用户看到
 * 登录墙。修法 = 请求前「临期先换令牌」（`client.ts::ensureFreshAccessToken`）。
 *
 * 本测试用**自定义 axios adapter** 模拟网络（零真实请求），锁定三条链路：
 * 1. 过期令牌 → 先 POST /auth/refresh，再用新令牌发业务请求；
 * 2. 令牌尚早 → 不刷新，原样发出；
 * 3. 服务端 401（令牌看似有效但被拒）→ 仍走 401 刷新并重试一次（防本次重构回归）。
 *
 * ✅ 符合 L2-004（可脱离浏览器环境单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';

// ── 浏览器环境最小替身（authStore/safeStorage 依赖 localStorage；hostBridge 依赖 window） ──
const store = new Map<string, string>();
const memoryStorage = {
  getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
  setItem: (key: string, value: string) => void store.set(key, String(value)),
  removeItem: (key: string) => void store.delete(key),
};
Object.assign(globalThis, {
  localStorage: memoryStorage,
  window: {
    localStorage: memoryStorage,
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  },
});

const STORAGE_ACCESS = 'loy_web_access_token';
const STORAGE_REFRESH = 'loy_web_refresh_token';

function b64url(text: string): string {
  return Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fakeJwt(exp: number): string {
  return `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ exp }))}.sig`;
}

const nowSec = () => Math.floor(Date.now() / 1000);
const expiredToken = fakeJwt(nowSec() - 60);
const freshToken = fakeJwt(nowSec() + 600);
const rotatedToken = fakeJwt(nowSec() + 900);

interface SeenRequest {
  method: string;
  url: string;
  auth: string;
}
const seen: SeenRequest[] = [];
let refreshCalls = 0;
/** 让第 N 个业务 GET 返回 401（模拟「令牌看似有效但服务端拒绝」）。 */
let rejectNextWith401 = false;
/** 业务 GET 在途时「别的通道换新令牌」的回调（模拟原生 __LOY_HOST_AUTH_TOKENS__ 推送）。 */
let mutateTokenBefore401: (() => void) | null = null;

function response(config: unknown, status: number, data: unknown) {
  return { data, status, statusText: '', headers: {}, config };
}

// 实例在 import 时快照 defaults.adapter ⇒ 必须先装好 mock，再动态 import client.ts
axios.defaults.adapter = async (config) => {
  const url = String(config.url ?? '');
  const method = String(config.method ?? 'get').toUpperCase();
  const auth = String(
    (config.headers as Record<string, unknown> | undefined)?.Authorization ??
      (config.headers as { get?: (k: string) => unknown } | undefined)?.get?.('Authorization') ??
      '',
  );
  seen.push({ method, url, auth });
  if (url.includes('/auth/refresh')) {
    refreshCalls += 1;
    return response(config, 200, { access_token: rotatedToken, refresh_token: `refresh-${refreshCalls}` });
  }
  if (rejectNextWith401 || mutateTokenBefore401) {
    rejectNextWith401 = false;
    // 在途改令牌：拦截器的「令牌已被别的通道换新」分支应直接重试，不再轮换
    mutateTokenBefore401?.();
    mutateTokenBefore401 = null;
    const status = 401;
    throw Object.assign(new Error('Request failed with status code 401'), {
      isAxiosError: true,
      config,
      response: response(config, status, { error: 'unauthorized' }),
    });
  }
  return response(config, 200, { period: '2026-11-27', families: [] });
};

const { default: client } = await import('../src/api/client.ts');

test('过期令牌：先换令牌，再用新令牌发业务请求', async () => {
  store.set(STORAGE_ACCESS, expiredToken);
  store.set(STORAGE_REFRESH, 'refresh-original');
  seen.length = 0;
  refreshCalls = 0;

  const res = await client.get('/game-rank/heat');

  assert.equal(res.status, 200);
  assert.equal(refreshCalls, 1, '过期令牌必须触发一次令牌轮换');
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.url}`),
    ['POST /api/auth/refresh', 'GET /game-rank/heat'],
  );
  assert.equal(seen[1].auth, `Bearer ${rotatedToken}`, '业务请求必须带新令牌');
  assert.equal(store.get(STORAGE_ACCESS), rotatedToken);
  assert.equal(store.get(STORAGE_REFRESH), 'refresh-1');
});

test('令牌尚早：不刷新，原样发出', async () => {
  store.set(STORAGE_ACCESS, freshToken);
  store.set(STORAGE_REFRESH, 'refresh-2');
  seen.length = 0;
  refreshCalls = 0;

  const res = await client.get('/game-rank/heat');

  assert.equal(res.status, 200);
  assert.equal(refreshCalls, 0);
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.url}`),
    ['GET /game-rank/heat'],
  );
  assert.equal(seen[0].auth, `Bearer ${freshToken}`);
});

test('服务端 401（令牌看似有效但被拒）：仍走 401 刷新并重试一次', async () => {
  store.set(STORAGE_ACCESS, freshToken);
  store.set(STORAGE_REFRESH, 'refresh-3');
  seen.length = 0;
  refreshCalls = 0;
  rejectNextWith401 = true;

  const res = await client.get('/game-rank/heat');

  assert.equal(res.status, 200);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.url}`),
    ['GET /game-rank/heat', 'POST /api/auth/refresh', 'GET /game-rank/heat'],
  );
  assert.equal(seen[2].auth, `Bearer ${rotatedToken}`);
  assert.equal(store.get(STORAGE_ACCESS), rotatedToken);
});

test('401 时令牌已被别的通道换新：直接重试，不再重复轮换', async () => {
  store.set(STORAGE_ACCESS, freshToken);
  store.set(STORAGE_REFRESH, 'refresh-4');
  seen.length = 0;
  refreshCalls = 0;
  const pushedToken = fakeJwt(nowSec() + 1200);
  mutateTokenBefore401 = () => store.set(STORAGE_ACCESS, pushedToken);

  const res = await client.get('/game-rank/heat');

  assert.equal(res.status, 200);
  assert.equal(refreshCalls, 0, '令牌已被换新时禁止再轮换一次');
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.url}`),
    ['GET /game-rank/heat', 'GET /game-rank/heat'],
  );
  assert.equal(seen[1].auth, `Bearer ${pushedToken}`);
});
