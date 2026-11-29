/**
 * 接口失败埋点纯函数单测（ADR-203 D8 · 2026-10-27）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/api-error-tracker.test.ts
 *
 * 覆盖（每条都对应一条采集纪律，改口径先改这里）：
 * - endpointOf：取首段路径、剥查询串/占位、绝对 URL 只取 pathname；
 * - shouldReport：5xx 与网络层（0/undefined）上报，4xx 不上报；
 * - noteApiError：埋点上报自身（update-events/analytics）与管理端（admin）被排除；
 * - 节流：同 method×endpoint×status 60s 内只上报一次；换 status / endpoint 各算一条；
 * - 未注入 sink 时不抛错（启动早期请求失败不影响业务）。
 *
 * ✅ 符合 L2-004（纯逻辑，零网络/零 UI）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  __resetApiErrorForTest,
  endpointOf,
  noteApiError,
  setApiErrorSink,
  shouldReport,
} from '../src/service/apiErrorTracker.ts';

interface Captured {
  eventType: string;
  payload: Record<string, unknown>;
}

function withSink(): Captured[] {
  const captured: Captured[] = [];
  __resetApiErrorForTest();
  setApiErrorSink((eventType, payload) => captured.push({ eventType, payload }));
  return captured;
}

test('endpointOf：取首段路径，剥查询串与绝对 URL 主机', () => {
  assert.equal(endpointOf('/teams/a1b2/edit?x=1'), 'teams');
  assert.equal(endpointOf('https://api.loyshowdown.com/api/ai/ask'), 'api');
  assert.equal(endpointOf('/'), 'root');
  assert.equal(endpointOf(''), 'unknown');
  assert.equal(endpointOf(undefined), 'unknown');
});

test('shouldReport：5xx 与网络层上报，4xx 不上报', () => {
  assert.equal(shouldReport(500), true);
  assert.equal(shouldReport(503), true);
  assert.equal(shouldReport(0), true, '无响应（断网/超时）= 需要知道');
  assert.equal(shouldReport(undefined), true);
  assert.equal(shouldReport(400), false);
  assert.equal(shouldReport(401), false, '未登录属业务预期');
  assert.equal(shouldReport(404), false);
});

test('noteApiError：埋点上报自身与管理端被排除（防自激）', () => {
  const captured = withSink();
  noteApiError({ method: 'POST', url: '/update-events/batch', status: 500 });
  noteApiError({ method: 'GET', url: '/analytics/upload', status: 502 });
  noteApiError({ method: 'GET', url: '/admin/analytics/overview', status: 500 });
  assert.equal(captured.length, 0);
});

test('noteApiError：5xx 上报一次，同键 60s 内不重复（断网风暴防护）', () => {
  const captured = withSink();
  noteApiError({ method: 'GET', url: '/teams', status: 500, latencyMs: 1200 });
  noteApiError({ method: 'GET', url: '/teams', status: 500, latencyMs: 1300 });
  assert.equal(captured.length, 1, '同 method|endpoint|status 限流');
  assert.equal(captured[0].eventType, 'api_error');
  assert.equal(captured[0].payload.endpoint, 'teams');
  assert.equal(captured[0].payload.phase, 'http');
  assert.equal(captured[0].payload.latency_ms, 1200);

  // 换 status / endpoint 各算一条（不同故障要能分别看见）。
  noteApiError({ method: 'GET', url: '/teams', status: 503 });
  noteApiError({ method: 'GET', url: '/pets', status: 500 });
  assert.equal(captured.length, 3);
});

test('noteApiError：无响应按 network/timeout 区分', () => {
  const captured = withSink();
  noteApiError({ method: 'GET', url: '/battles', status: undefined });
  noteApiError({ method: 'POST', url: '/pets', status: undefined, timeout: true });
  assert.equal(captured.length, 2);
  assert.equal(captured[0].payload.phase, 'network');
  assert.equal(captured[0].payload.status, 0);
  assert.equal(captured[1].payload.phase, 'timeout');
});

test('noteApiError：未注入 sink 时不抛错（启动早期请求失败不外溢）', () => {
  __resetApiErrorForTest();
  assert.doesNotThrow(() => noteApiError({ method: 'GET', url: '/teams', status: 500 }));
});

test('noteApiError：4xx 不产生事件', () => {
  const captured = withSink();
  noteApiError({ method: 'GET', url: '/teams', status: 404 });
  assert.equal(captured.length, 0);
});
