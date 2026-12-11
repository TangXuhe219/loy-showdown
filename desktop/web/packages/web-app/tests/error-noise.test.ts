/**
 * 全局错误过滤单测（2026-12-12 发版闸 triage）。
 *
 * 口径：只过滤 Axios 4xx 与跨域 opaque `Script error.`；5xx/网络/普通异常必须继续上报。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNonActionableRejection, isOpaqueScriptErrorMessage } from '../src/core/errorNoise';

test('Axios 4xx 视为客户端可处理，不上报', () => {
  for (const status of [400, 401, 403, 404, 422, 429]) {
    assert.equal(
      isNonActionableRejection({ isAxiosError: true, response: { status } }),
      true,
      `status ${status}`,
    );
  }
});

test('Axios 5xx / 无响应 / 非 Axios 异常继续上报', () => {
  assert.equal(
    isNonActionableRejection({ isAxiosError: true, response: { status: 500 } }),
    false,
  );
  assert.equal(isNonActionableRejection({ isAxiosError: true, response: undefined }), false);
  assert.equal(isNonActionableRejection(new Error('boom')), false);
  assert.equal(isNonActionableRejection('plain string'), false);
  assert.equal(isNonActionableRejection(null), false);
});

test('跨域 opaque Script error. 不上报', () => {
  assert.equal(isOpaqueScriptErrorMessage('Script error.'), true);
  assert.equal(isOpaqueScriptErrorMessage('  script error  '), true);
});

test('同源真实错误消息不被误过滤', () => {
  assert.equal(isOpaqueScriptErrorMessage('Script error: boom'), false);
  assert.equal(isOpaqueScriptErrorMessage('TypeError: x is undefined'), false);
  assert.equal(isOpaqueScriptErrorMessage(''), false);
});
