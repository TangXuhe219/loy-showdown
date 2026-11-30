/**
 * 「玩家榜 精灵小头像显示」账号级偏好单测（ADR-435）。
 *
 * 锁定四条口径：
 * 1. 默认关（原本 UI），无镜像不回退；
 * 2. 写入 = 本地镜像立即生效 + `/settings/ui-hints` 合并补丁推送（键 `game_rank_spirits_shown`）；
 * 3. 订阅者即时收到变更；
 * 4. boot 同步：服务端布尔值覆盖镜像，缺键保持现状（降级不回退）。
 *
 * 网络用自定义 axios adapter 模拟（零真实请求），localStorage/window 用内存替身。
 * ✅ 符合 L2-004（可脱离浏览器环境单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';

// ── 浏览器环境最小替身（safeStorage 依赖 localStorage） ──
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

const LOCAL_KEY = 'loy.gameRank.spiritsShown.v1';
const SERVER_KEY = 'game_rank_spirits_shown';

/** 模拟服务端扁平布尔 blob（PUT 合并补丁语义）。 */
const remoteHints: Record<string, boolean> = {};
const seen: Array<{ method: string; url: string; body: unknown }> = [];
/** 模拟服务端故障（GET/PUT 抛 500）。 */
let failRequests = false;

function response(config: unknown, status: number, data: unknown) {
  return { data, status, statusText: '', headers: {}, config };
}

// 实例在 import 时快照 defaults.adapter ⇒ 必须先装好 mock，再动态 import 被测模块
axios.defaults.adapter = async (config) => {
  const url = String(config.url ?? '');
  const method = String(config.method ?? 'get').toUpperCase();
  const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  seen.push({ method, url, body });
  if (failRequests) {
    throw Object.assign(new Error('Request failed with status code 500'), {
      isAxiosError: true,
      config,
      response: response(config, 500, { error: 'boom' }),
    });
  }
  if (url.includes('/settings/ui-hints')) {
    if (method === 'PUT') {
      for (const [k, v] of Object.entries(body as Record<string, boolean>)) remoteHints[k] = v;
      return response(config, 200, { ...remoteHints });
    }
    return response(config, 200, { ...remoteHints });
  }
  return response(config, 200, {});
};

const pref = await import('../src/core/gameRankSpiritsPreference.ts');

test('默认关：无镜像 = 原本 UI', () => {
  assert.equal(pref.getGameRankSpiritsShown(), false);
});

test('写入：镜像立即生效 + ui-hints 合并补丁推送', async () => {
  seen.length = 0;
  pref.setGameRankSpiritsShown(true);
  assert.equal(pref.getGameRankSpiritsShown(), true, '本地必须立即生效');
  assert.equal(store.get(LOCAL_KEY), '1');
  // 推送是异步的：等微任务排空
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.url}`),
    ['PUT /settings/ui-hints'],
  );
  assert.deepEqual(seen[0].body, { [SERVER_KEY]: true });
  assert.equal(remoteHints[SERVER_KEY], true);
});

test('订阅：变更即时通知', () => {
  const got: boolean[] = [];
  const off = pref.subscribeGameRankSpiritsShown((v) => got.push(v));
  pref.setGameRankSpiritsShown(false);
  off();
  pref.setGameRankSpiritsShown(true);
  assert.deepEqual(got, [false], '退订后不应再收到');
  assert.equal(pref.getGameRankSpiritsShown(), true);
});

test('boot 同步：服务端布尔覆盖镜像，缺键保持现状', async () => {
  // 本地先切到 false 并等它的 PUT 落地，再模拟「换设备后服务端另有真值 true」
  pref.setGameRankSpiritsShown(false);
  await new Promise((r) => setTimeout(r, 0));
  remoteHints[SERVER_KEY] = true;
  await pref.syncGameRankSpiritsShownOnBoot();
  assert.equal(pref.getGameRankSpiritsShown(), true, '服务端值必须覆盖镜像');

  // 服务端缺键 → 保持现状（true 不回退）
  delete remoteHints[SERVER_KEY];
  await pref.syncGameRankSpiritsShownOnBoot();
  assert.equal(pref.getGameRankSpiritsShown(), true, '缺键 = 保持镜像，不回退');
});

test('boot 同步：请求失败保持镜像（降级不回退）', async () => {
  pref.setGameRankSpiritsShown(false);
  failRequests = true;
  await pref.syncGameRankSpiritsShownOnBoot();
  failRequests = false;
  assert.equal(pref.getGameRankSpiritsShown(), false);
});
