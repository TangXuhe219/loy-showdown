/**
 * ADR-445 D3.5：伤害预估内容缓存键必须含信念版本（源文本断言）。
 *
 * 为什么用源文本：`assistantBattleMirror` 顶层 import wasm 产物，单测进程直接 import
 * 会拉起重型依赖；本仓既有同类断言（`spectate_no_forecast.test.ts`）同法。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
);

test('预估缓存键 = ctxHash × beliefVersion × settlementKey', () => {
  assert.match(
    src,
    /previewCacheKeyOf\(ctxHash,\s*beliefVersion,\s*settlementKey\)/,
    '取键必须带信念版本与结算值（ADR-457）',
  );
  assert.match(src, /previewHashCache\.get\(cacheKey\)/, '命中必须用带版本的键');
  assert.match(src, /previewHashCache\.set\(cacheKey/, '写入必须用带版本的键');
});

test('两个 reset 入口都推进 beliefVersion（否则新局命中旧区间）', () => {
  const newGameAt = src.indexOf('export function resetBattleMirrorForNewGame');
  assert.ok(newGameAt > 0, '找不到 resetBattleMirrorForNewGame');
  const newGameBody = src.slice(newGameAt, newGameAt + 3000);
  assert.match(newGameBody, /beliefVersion \+= 1;/, 'resetBattleMirrorForNewGame 必须自增');

  const sessionAt = src.indexOf('function resetSessionState');
  assert.ok(sessionAt > 0, '找不到 resetSessionState');
  const sessionBody = src.slice(sessionAt, sessionAt + 3000);
  assert.match(sessionBody, /beliefVersion \+= 1;/, 'resetSessionState 必须自增');
});
