/**
 * 军师前提三态（2026-11-13 局9）。
 *
 * 背景：用户原话「让 AI 军师吃到有效的前提，并让 AI 军师已知有效是关键」——
 * 面板必须先回答「这次建议基于什么」，而不是只给结论或静默停发。
 *
 * 本测试锁三态判定的纯规则（与 OverlayRoot.advisorPremises 同构）：
 * - 身份：任一侧出战名空 ⇒ unknown；activeUnconfirmed ⇒ degraded；否则 ok
 * - 技能面：protocol ⇒ ok；engine ⇒ degraded；其他 ⇒ unknown
 * - 名单揭示：6 ⇒ ok；3~5 ⇒ degraded；<3 ⇒ unknown
 */
import test from 'node:test';
import assert from 'node:assert/strict';

type St = 'ok' | 'degraded' | 'unknown';

function identityStatus(myName: string, enName: string, unconfirmed: boolean): St {
  if (!myName.trim() || !enName.trim()) return 'unknown';
  return unconfirmed ? 'degraded' : 'ok';
}

function faceStatus(src: string | undefined): St {
  if (src === 'protocol') return 'ok';
  return src === 'engine' ? 'degraded' : 'unknown';
}

function revealStatus(revealed: number): St {
  if (revealed >= 6) return 'ok';
  return revealed >= 3 ? 'degraded' : 'unknown';
}

test('身份：一方未判定 ⇒ unknown（不谎报已确认）', () => {
  assert.equal(identityStatus('机幕方舟', '', false), 'unknown');
  assert.equal(identityStatus('', '', false), 'unknown');
});

test('身份：onField 非唯一 ⇒ degraded', () => {
  assert.equal(identityStatus('机幕方舟', '水灵', true), 'degraded');
});

test('身份：双方确认且唯一 ⇒ ok', () => {
  assert.equal(identityStatus('机幕方舟', '水灵', false), 'ok');
});

test('技能面：协议面 ok / 引擎面 degraded / 无证据 unknown', () => {
  assert.equal(faceStatus('protocol'), 'ok');
  assert.equal(faceStatus('engine'), 'degraded');
  assert.equal(faceStatus(undefined), 'unknown');
});

test('揭示度：6 ok / 3-5 degraded / <3 unknown', () => {
  assert.equal(revealStatus(6), 'ok');
  assert.equal(revealStatus(4), 'degraded');
  assert.equal(revealStatus(2), 'unknown');
});
