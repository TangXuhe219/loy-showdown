/**
 * 盒子客户端核心单测（ADR-426 D4）。
 *
 * 只测「无依赖核心」：地址归一化 / 鉴权头 / 失败分类 / 配对两步的请求形状。
 * 快照解析复用 parsePetBoxSnapshot（由 boxAgent.ts 组合），不在本文件的覆盖面内。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/box-agent.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BoxAgentError,
  buildBoxHeaders,
  clearBoxConfig,
  codeFromStatus,
  createBoxTransport,
  loadBoxConfig,
  normalizeBoxBaseUrl,
  saveBoxConfig,
} from '../src/api/boxAgentCore.ts';

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

test('normalizeBoxBaseUrl：补协议、去尾斜杠、空串原样', () => {
  assert.equal(normalizeBoxBaseUrl('192.168.137.1:49777'), 'http://192.168.137.1:49777');
  assert.equal(normalizeBoxBaseUrl('  http://192.168.137.1:49777/  '), 'http://192.168.137.1:49777');
  assert.equal(normalizeBoxBaseUrl('https://box.local:49777///'), 'https://box.local:49777');
  assert.equal(normalizeBoxBaseUrl(''), '');
});

test('buildBoxHeaders：Bearer + 契约版本', () => {
  const headers = buildBoxHeaders({ baseUrl: 'http://127.0.0.1:49777', token: 'abc' });
  assert.deepEqual(headers, {
    authorization: 'Bearer abc',
    'x-contract-version': '1',
  });
});

test('codeFromStatus：401/409/404 各自稳定分类', () => {
  assert.equal(codeFromStatus(401), 'box_unauthorized');
  assert.equal(codeFromStatus(409), 'box_contract_mismatch');
  assert.equal(codeFromStatus(404), 'box_uid_not_found');
  assert.equal(codeFromStatus(500), 'box_bad_response');
});

test('配置：无 localStorage 时读写都不抛（Node 环境）', () => {
  assert.equal(loadBoxConfig(), null);
  assert.doesNotThrow(() => saveBoxConfig({ baseUrl: 'x', token: 'y' }));
  assert.doesNotThrow(() => clearBoxConfig());
});

test('GET 失败：401 ⇒ box_unauthorized（带 message 与 status）', async () => {
  const transport = createBoxTransport(async () => jsonResponse(401, { message: '访问密钥无效' }));
  await assert.rejects(
    () => transport.get({ baseUrl: 'http://127.0.0.1:1', token: 't' }, '/v1/box/health'),
    (error: unknown) => {
      assert.ok(error instanceof BoxAgentError);
      assert.equal(error.code, 'box_unauthorized');
      assert.equal(error.status, 401);
      assert.match(error.message, /访问密钥无效/);
      return true;
    },
  );
});

test('GET 网络异常 ⇒ box_unreachable', async () => {
  const transport = createBoxTransport(async () => {
    throw new Error('connect ECONNREFUSED');
  });
  await assert.rejects(
    () => transport.get({ baseUrl: 'http://127.0.0.1:1', token: 't' }, '/v1/box/health'),
    (error: unknown) => {
      assert.ok(error instanceof BoxAgentError);
      assert.equal(error.code, 'box_unreachable');
      return true;
    },
  );
});

test('配对第二步：成功返回归一化地址与密钥，请求体带确认码', async () => {
  let seenUrl = '';
  let seenBody = '';
  const transport = createBoxTransport(async (url, init) => {
    seenUrl = url;
    seenBody = String(init?.body ?? '');
    return jsonResponse(200, { access_key: 'k'.repeat(64) });
  });

  const result = await transport.pairExchange('192.168.137.1:49777/', 'pair-token', '123456');
  assert.equal(seenUrl, 'http://192.168.137.1:49777/v1/pairing/exchange');
  assert.equal(result.baseUrl, 'http://192.168.137.1:49777');
  assert.equal(result.token.length, 64);
  const body = JSON.parse(seenBody) as Record<string, string>;
  assert.equal(body.pairing_token, 'pair-token');
  assert.equal(body.confirm_code, '123456');
  assert.equal(body.client_platform, 'web');
});

test('配对第二步：响应缺 access_key ⇒ box_bad_response（不静默当已连接）', async () => {
  const transport = createBoxTransport(async () => jsonResponse(200, {}));
  await assert.rejects(
    () => transport.pairExchange('127.0.0.1:49777', 't', '000000'),
    (error: unknown) => {
      assert.ok(error instanceof BoxAgentError);
      assert.equal(error.code, 'box_bad_response');
      return true;
    },
  );
});

test('配对第一步：POST /v1/pairing/request（公共端点，不带鉴权头）', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const transport = createBoxTransport(async (url, init) => {
    seenUrl = url;
    seenMethod = String(init?.method ?? 'GET');
    return jsonResponse(200, { pairing_token: 'pt', confirm_code: '654321' });
  });

  const pairing = await transport.pairRequest('192.168.137.1:49777');
  assert.equal(seenUrl, 'http://192.168.137.1:49777/v1/pairing/request');
  assert.equal(seenMethod, 'POST');
  assert.equal(pairing.confirm_code, '654321');
});
