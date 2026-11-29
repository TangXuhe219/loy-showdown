/**
 * 运营埋点队列纯逻辑单测（ADR-048 波次 2 W-1 验收）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/event-queue.test.ts
 *
 * 覆盖（ADR-048 §五 波次 2 W-1 验收项）：
 * - **入队**：事件结构、`page_key`/`payload` 可选字段的正确携带；
 * - **幂等键安全**：`nextUniqueTimestamp` 严格单调递增（防同毫秒同类型事件被服务端去重吞掉
 *   ——S-2 测试已实证该坑会造成静默丢数）；
 * - **丢弃**：超期裁剪、超容量丢最旧、**丢弃数量显式返回**（L1-019 不静默）；
 * - **批次切块**：≤上限、保序、空数组；
 * - **错误分类**：401 / 4xx / 5xx / 网络 的四分法与退避决策；
 * - **存储不可用降级**：localStorage 抛错时读返回空、写静默跳过（不抛）。
 *
 * 说明：网络编排（service/eventTracker.ts）含 axios 依赖，不在本单测范围——其
 * 「未同意不上报 / 退避 / 401 停轮询」行为与既有 `matchReportQueue.ts` 同构，
 * 复用同一套已上线验证的模式（见该文件头部注释）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）、L1-019（丢弃显式计数）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBatchBody,
  chunkEvents,
  classifyTrackError,
  generateLocalId,
  isSessionExpired,
  MAX_BATCH_SIZE,
  MAX_QUEUE_SIZE,
  nextUniqueTimestamp,
  pruneQueue,
  RETENTION_MS,
  SESSION_IDLE_MS,
  toRfc3339,
  type QueuedEvent,
} from '../src/data/eventQueueStore.ts';

function ev(eventType: string, queuedAtMs: number, extra: Partial<QueuedEvent> = {}): QueuedEvent {
  return {
    event_type: eventType,
    timestamp: toRfc3339(queuedAtMs),
    _queuedAtMs: queuedAtMs,
    ...extra,
  };
}

// ── 幂等键安全 ──

test('nextUniqueTimestamp 严格单调递增（同毫秒内也唯一）', () => {
  let last = 0;
  const same = 1_700_000_000_000;
  const seen = new Set<number>();
  for (let i = 0; i < 50; i++) {
    last = nextUniqueTimestamp(last, same); // 刻意全部传同一毫秒
    assert.ok(!seen.has(last), `时间戳重复：${last}（会被服务端幂等去重吞掉）`);
    seen.add(last);
  }
  // 时钟回拨也必须继续递增（单调性优先于真实性：幂等键碰撞的代价远大于时间戳偏差 1ms）
  const afterBackwardClock = nextUniqueTimestamp(last, same - 10_000);
  assert.ok(afterBackwardClock > last);
});

test('nextUniqueTimestamp 在时钟前进时直接采用当前时间', () => {
  assert.equal(nextUniqueTimestamp(1000, 2000), 2000);
});

// ── 会话切分 ──

test('isSessionExpired 以 30 分钟为界（边界值含等号）', () => {
  const base = 1_700_000_000_000;
  assert.equal(isSessionExpired(base, base + SESSION_IDLE_MS - 1), false);
  assert.equal(isSessionExpired(base, base + SESSION_IDLE_MS), true);
  assert.equal(SESSION_IDLE_MS, 30 * 60 * 1000, '会话阈值须为 30 分钟（GA4 同款，ADR-048 AD-3.1）');
});

// ── 裁剪与丢弃 ──

test('pruneQueue 丢弃超期条目并显式回报数量', () => {
  const now = 1_700_000_000_000;
  const fresh = ev('page_view', now - 1000);
  const expired = ev('page_view', now - RETENTION_MS - 1);
  const { kept, droppedExpired, droppedOverflow } = pruneQueue([expired, fresh], now);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]._queuedAtMs, fresh._queuedAtMs);
  assert.equal(droppedExpired, 1);
  assert.equal(droppedOverflow, 0);
});

test('pruneQueue 超容量丢最旧（保留最新 MAX_QUEUE_SIZE 条）', () => {
  const now = 1_700_000_000_000;
  const events = Array.from({ length: MAX_QUEUE_SIZE + 7 }, (_, i) => ev('page_view', now - 10_000 + i));
  const { kept, droppedExpired, droppedOverflow } = pruneQueue(events, now);
  assert.equal(kept.length, MAX_QUEUE_SIZE);
  assert.equal(droppedExpired, 0);
  assert.equal(droppedOverflow, 7);
  // 丢的是最旧的：保留段的首条应为原数组下标 7
  assert.equal(kept[0]._queuedAtMs, events[7]._queuedAtMs);
});

test('pruneQueue 空数组与全量保留的边界', () => {
  assert.deepEqual(pruneQueue([], 1000), { kept: [], droppedExpired: 0, droppedOverflow: 0 });
  const one = ev('app_launch', 500);
  assert.deepEqual(pruneQueue([one], 1000).kept, [one]);
});

// ── 批次切块与上报体 ──

test('chunkEvents 按 200 切块、保序、空数组返回空', () => {
  assert.deepEqual(chunkEvents([]), []);
  assert.equal(chunkEvents(Array.from({ length: 199 }, (_, i) => ev('e', i))).length, 1);
  const chunks = chunkEvents(Array.from({ length: 401 }, (_, i) => ev('e', i)));
  assert.deepEqual(chunks.map((c) => c.length), [200, 200, 1]);
  // 保序：首块首条即原首条
  assert.equal(chunks[0][0]._queuedAtMs, 0);
  assert.equal(chunks[2][0]._queuedAtMs, 400);
});

test('buildBatchBody 剥离本地字段并只在有值时带 page_key/payload', () => {
  const body = buildBatchBody('dev-1', { platform: 'web', app_version: 'b1', session_id: 's1' }, [
    ev('page_view', 1000, { page_key: 'home', payload: { load_ms: 12 } }),
    ev('app_launch', 2000),
  ]);
  assert.equal(body.client_id, 'dev-1');
  assert.deepEqual(body.context, { platform: 'web', app_version: 'b1', session_id: 's1' });

  const [withExtras, bare] = body.events;
  assert.equal(withExtras.page_key, 'home');
  assert.deepEqual(withExtras.payload, { load_ms: 12 });
  // 本地字段不得外泄（服务端契约无此键）
  assert.ok(!('_queuedAtMs' in withExtras), '本地字段 _queuedAtMs 不得进入上报体');
  assert.ok(!('page_key' in bare), '无 page_key 时不应带空键');
  assert.ok(!('payload' in bare), '无 payload 时不应带空键');
});

test('buildBatchBody 不修改入参数组（纯函数）', () => {
  const input = [ev('e', 1, { page_key: 'p' })];
  buildBatchBody('d', { platform: 'web', app_version: 'v', session_id: 's' }, input);
  assert.deepEqual(Object.keys(input[0]).sort(), ['_queuedAtMs', 'event_type', 'page_key', 'timestamp']);
});

// ── 错误分类（决定重试/丢弃） ──

test('classifyTrackError 四分法：401 / 4xx / 5xx / 网络', () => {
  const withStatus = (status?: number) => ({ response: status === undefined ? undefined : { status } });
  assert.equal(classifyTrackError(withStatus(401)), 'auth');
  assert.equal(classifyTrackError(withStatus(400)), 'permanent', '超限/参数非法重试无意义');
  assert.equal(classifyTrackError(withStatus(403)), 'permanent');
  assert.equal(classifyTrackError(withStatus(404)), 'permanent');
  assert.equal(classifyTrackError(withStatus(500)), 'retryable');
  assert.equal(classifyTrackError(withStatus(502)), 'retryable');
  assert.equal(classifyTrackError(withStatus()), 'retryable', '网络层失败（无 response）应重试');
  assert.equal(classifyTrackError(new Error('timeout')), 'retryable');
});

// ── 存储不可用降级 ──

test('localStorage 不可用时读返回空、写不抛（隐私模式降级）', async () => {
  const original = (globalThis as { localStorage?: unknown }).localStorage;
  // 模拟隐私模式：访问即抛
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError: storage disabled');
    },
  });
  try {
    const mod = await import('../src/data/eventQueueStore.ts');
    assert.deepEqual(mod.loadQueue(), [], '读取应降级为空队列而非抛错');
    assert.doesNotThrow(() => mod.saveQueue([ev('page_view', 1)]), '写入应静默跳过');
    assert.doesNotThrow(() => mod.clearQueue());
    assert.doesNotThrow(() => mod.getDeviceId(), '设备 ID 生成不得因存储不可用而抛');
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: original });
    }
  }
});

test('generateLocalId 生成可区分的唯一 ID', () => {
  const ids = new Set(Array.from({ length: 200 }, () => generateLocalId('sess')));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^sess_\d+_[a-z0-9]+$/);
});

// ── page_key 归一化（防漏页 / 防高基数） ──

test('resolvePageKey 优先语义键；未覆盖路由回落首段并加 raw: 前缀', async () => {
  const { resolvePageKey } = await import('../src/data/eventQueueStore.ts');
  assert.equal(resolvePageKey('route_pet_detail', '/pokedex/443'), 'route_pet_detail');
  // routeTitle 表缺项时不静默丢页；但也绝不把带 ID 的路径原样当键（高基数会撑爆页面维度）
  assert.equal(resolvePageKey(null, '/tools/pet/443'), 'raw:tools');
  assert.equal(resolvePageKey(null, '/pokedex/443/detail'), 'raw:pokedex');
  assert.equal(resolvePageKey(null, '/'), 'raw:root');
  assert.equal(resolvePageKey(null, ''), 'raw:root');
});

// ── 版本标识 ──

test('resolveAppVersion 取注入的 build_id；未注入时回落 dev，绝不臆造假版本号', async () => {
  const { resolveAppVersion } = await import('../src/data/eventQueueStore.ts');
  // 注：`tests/ts-resolve-hook.mjs` 会给裸 Node 打 `import.meta.env` 桩
  // （`VITE_APP_BUILD_ID: 'test'`），故此处期望值即该桩值——断言按「注入优先」的真实契约写，
  // 不写死 'dev'（那会在更换桩值时变成脆弱测试）。
  const injected = import.meta.env?.VITE_APP_BUILD_ID;
  const expected = injected && injected.length > 0 ? injected : 'dev';
  assert.equal(resolveAppVersion(), expected);
  // 关键契约：绝不返回 '0.0.0' 这类看起来像真版本的假值（L1-019）
  assert.notEqual(resolveAppVersion(), '0.0.0');
});

// ── 契约常量与生成产物一致性 ──

test('批次上限与生成产物事件名可用', async () => {
  assert.equal(MAX_BATCH_SIZE, 200, '须与服务端 routes/update_events.rs::MAX_BATCH_SIZE 一致');
  const { TrackEvents } = await import('../src/analytics/trackEvents.generated.ts');
  // 抽样：会话与页面基础事件必须存在（生成链断链会在此暴露）
  for (const key of ['APP_LAUNCH', 'SESSION_START', 'SESSION_END', 'PAGE_VIEW', 'PAGE_LEAVE'] as const) {
    assert.equal(typeof TrackEvents[key], 'string', `生成产物缺少 ${key}`);
  }
  assert.equal(TrackEvents.SESSION_START, 'session_start');
});
