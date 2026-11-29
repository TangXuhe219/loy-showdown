/**
 * 存量本地配置解析单测（E-32 / ADR-045 L49「检测到本地旧配置 → 引导『导入为档案』」）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/ai-legacy-config.test.ts
 *
 * 覆盖：
 * - 无明文 Key（缺省 / 空串 / 纯空白）⇒ `null`，不打扰用户；
 * - 有 Key 无旧配置 ⇒ 仅带 Key 的草稿（其余字段留给用户手填，不臆造默认值）；
 * - 旧配置合法 ⇒ 协议 / 模型 / 端点逐项摘取；
 * - 非法取值（未知协议 / 非字符串 / 空串）⇒ 逐项忽略，不抛错；
 * - 旧 blob 损坏（非法 JSON / JSON 数组 / null）⇒ 降级为仅带 Key，绝不抛。
 *
 * ✅ 符合 L2-004（纯解析逻辑可脱离平台独立单测）、L1-019（非法取值显式忽略，不静默填近似值）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseLegacyImportDraft } from '../src/stores/aiLegacyConfig.ts';

test('无明文 Key 时返回 null（不产生无意义的导入引导）', () => {
  assert.equal(parseLegacyImportDraft(null, null), null);
  assert.equal(parseLegacyImportDraft('', null), null);
  assert.equal(parseLegacyImportDraft('   ', null), null);
  assert.equal(parseLegacyImportDraft(null, '{"model":"gpt-4o"}'), null);
});

test('仅有 Key、无旧配置 ⇒ 草稿只带 Key', () => {
  assert.deepEqual(parseLegacyImportDraft('  sk-abc  ', null), { key: 'sk-abc' });
});

test('旧配置合法 ⇒ 摘取协议 / 模型 / 端点（并去除首尾空白）', () => {
  const raw = JSON.stringify({
    protocol: 'anthropic_messages',
    model: ' claude-sonnet-4 ',
    endpoint: ' https://api.anthropic.com ',
    style: 'fact',
    historyLimit: 10,
  });
  assert.deepEqual(parseLegacyImportDraft('sk-abc', raw), {
    key: 'sk-abc',
    protocol: 'anthropic_messages',
    model: 'claude-sonnet-4',
    endpoint: 'https://api.anthropic.com',
  });
});

test('非法取值逐项忽略（未知协议 / 非字符串 / 空串），不臆造默认值', () => {
  const raw = JSON.stringify({
    protocol: 'gemini_native',
    model: 42,
    endpoint: '   ',
    style: 'fact',
  });
  assert.deepEqual(parseLegacyImportDraft('sk-abc', raw), { key: 'sk-abc' });
});

test('旧 blob 损坏时降级为仅带 Key，绝不抛错', () => {
  for (const broken of ['{ not json', '[]', 'null', '"text"']) {
    assert.deepEqual(parseLegacyImportDraft('sk-abc', broken), { key: 'sk-abc' }, broken);
  }
});
