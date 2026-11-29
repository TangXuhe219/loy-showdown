/**
 * ADR-393 身份仲裁纯函数守卫（2026-11-23 好友对战连打实锤）。
 *
 * 回归向量取自真实账本 ledger_1795414351827：
 *   我方真身 604988215（401 段：402..406 池簇），陈旧判定 907128850；
 *   06:15:29 死讯 raw(f1=1/f2=401 owner=604988215) 被判「死者=enemy」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { deathIdentityVerdict, soleOwnerIdentity } from '../src/lib/identityArbiter.ts';

// ── 规则 A：唯一簇主 ─────────────────────────────────────────────────────────

test('规则 A：簇主只有一组且 ≠ 当前判定 ⇒ 改判为该组（本局实锤向量）', () => {
  // 0x131a 池簇 402..406 的簇主全是 604988215；当前判定是另一账号。
  assert.equal(soleOwnerIdentity([604988215, 604988215, 604988215], 907128850), 604988215);
});

test('规则 A：与当前判定一致 ⇒ null（零副作用，不重复写）', () => {
  assert.equal(soleOwnerIdentity([604988215, 604988215], 604988215), null);
});

test('规则 A：当前未判定 ⇒ 直接采用唯一簇主', () => {
  assert.equal(soleOwnerIdentity([604988215], null), 604988215);
});

test('规则 A：两组簇主 ⇒ 不判（只漏不错，敌方池若也下发不会误伤）', () => {
  assert.equal(soleOwnerIdentity([604988215, 907128850], 907128850), null);
  assert.equal(soleOwnerIdentity([604988215, 907128850], null), null);
});

test('规则 A：无簇主 / 全 0 ⇒ 不判', () => {
  assert.equal(soleOwnerIdentity([], null), null);
  assert.equal(soleOwnerIdentity([0, -1], 907128850), null);
});

test('规则 A：重复值去重后仍算一组', () => {
  assert.equal(
    soleOwnerIdentity([604988215, 604988215, 604988215, 604988215], 907128850),
    604988215,
  );
});

// ── 规则 B：死讯反证 ─────────────────────────────────────────────────────────

test('规则 B：owner 与死者簇簇主吻合、≠ 当前判定 ⇒ 翻转（本局实锤向量）', () => {
  const v = deathIdentityVerdict({
    ownerId: 604988215,
    deadCluster: 401,
    currentMy: 907128850,
    knownPlayers: [604988215, 907128850],
    deadClusterOwner: 604988215,
  });
  assert.deepEqual(v, { action: 'flip', myPlayerId: 604988215 });
});

test('规则 B：owner 就是当前判定 ⇒ 保持（死者真是我方，正常路径）', () => {
  const v = deathIdentityVerdict({
    ownerId: 604988215,
    deadCluster: 402,
    currentMy: 604988215,
    knownPlayers: [604988215, 907128850],
    deadClusterOwner: 604988215,
  });
  assert.deepEqual(v, { action: 'keep' });
});

test('规则 B：簇主缺席 ⇒ 保持（单凭 owner 不足以翻转，可能死者真是敌方）', () => {
  const v = deathIdentityVerdict({
    ownerId: 604988215,
    deadCluster: 401,
    currentMy: 907128850,
    knownPlayers: [604988215, 907128850],
    deadClusterOwner: undefined,
  });
  assert.deepEqual(v, { action: 'keep' });
});

test('规则 B：簇主与 owner 不吻合 ⇒ 保持（两条协议字段矛盾，不采信）', () => {
  const v = deathIdentityVerdict({
    ownerId: 604988215,
    deadCluster: 401,
    currentMy: 907128850,
    knownPlayers: [604988215, 907128850],
    deadClusterOwner: 907128850,
  });
  assert.deepEqual(v, { action: 'keep' });
});

test('规则 B：owner 不在本局已知玩家集合 ⇒ 保持（观战/帧损坏不据未知 id 翻转）', () => {
  const v = deathIdentityVerdict({
    ownerId: 738627582,
    deadCluster: 401,
    currentMy: 907128850,
    knownPlayers: [604988215, 907128850],
    deadClusterOwner: 738627582,
  });
  assert.deepEqual(v, { action: 'keep' });
});

test('规则 B：当前未判定 ⇒ 保持（无「判反」可言，交给规则 A）', () => {
  const v = deathIdentityVerdict({
    ownerId: 604988215,
    deadCluster: 401,
    currentMy: null,
    knownPlayers: [604988215],
    deadClusterOwner: 604988215,
  });
  assert.deepEqual(v, { action: 'keep' });
});

test('规则 B：owner 缺席/非法 ⇒ 保持', () => {
  const base = {
    deadCluster: 401,
    currentMy: 907128850,
    knownPlayers: [604988215, 907128850],
    deadClusterOwner: 604988215,
  };
  assert.deepEqual(deathIdentityVerdict({ ...base, ownerId: null }), { action: 'keep' });
  assert.deepEqual(deathIdentityVerdict({ ...base, ownerId: undefined }), { action: 'keep' });
  assert.deepEqual(deathIdentityVerdict({ ...base, ownerId: 0 }), { action: 'keep' });
});
