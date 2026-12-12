/**
 * ADR-414 AD-3（2026-11-26 二轮修订）· 显示层模式判定**稳定化**（`lib/assistantViewMode.ts`）。
 *
 * 锁死四件事（任务验收的四例）：
 * ① 正证粘滞不降级——本局命中 0x3bc / 0x130b 任一 ⇒ participate，此后身份判定回 spectate
 *    或回合继续收束都不得降级；换局复位才清。
 * ② 迟到单向升格——先落定 spectate，迟到证据只做 spectate → participate，不做反向降级。
 * ③ 观战阈值——回合收束 0/1 次维持 unknown（不声明），≥2 次且零正证才落定 spectate。
 * ④ 换局复位——粘滞标记 / 收束计数 / 0x130b 证据都不跨局。
 *
 * 另锁「身份直接判定」的口径（ADR-225 角标裁决 = 观战唯一正面来源，不等收束阈值），
 * 与 AD-3 ② 的负向置信判据分层共存——它是「已落定」，不是「判定中」。
 *
 * 模块是零依赖叶子单例（会话级状态），每例用 `newBattle()` 复位到干净新局。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyViewModeOverride,
  getViewMode,
  getViewModeEvidence,
  noteEpochForViewMode,
  noteEvidence0x130b,
  noteIdentityVerdict,
  noteRoundClosed,
  resetViewModeForNewBattle,
} from '../src/lib/assistantViewMode.ts';

/** 会话级纪元高水位只增不减：每例分配一个新纪元值，保证「纪元自增」语义可触发。 */
let sessionEpoch = 500;
function nextEpoch(): number {
  sessionEpoch += 1;
  return sessionEpoch;
}

/**
 * 复位到「全新一局、零证据」：第一次复位消费在途 pending 0x3bc（纪元自增证据），
 * 第二次落干净基线——否则上一例的纪元自增会按设计转成本局的 0x3bc 正证。
 */
function newBattle(): void {
  applyViewModeOverride('auto');
  resetViewModeForNewBattle();
  resetViewModeForNewBattle();
}

test('① 正证粘滞：0x130b 命中后本局不降级（收束 / 身份判观战都盖不掉）', () => {
  newBattle();
  assert.equal(getViewMode(), 'unknown');

  noteEvidence0x130b();
  assert.equal(getViewMode(), 'participate', '0x130b = 行动级铁证 ⇒ participate');

  // 继续收束 ≥2 次（负向置信的观战判据）+ 身份判定回 spectate（角标裁决）：
  // AD-3 ① 要求正证粘滞，两者都不得把模式翻回 spectate。
  noteRoundClosed();
  noteRoundClosed();
  noteRoundClosed();
  noteIdentityVerdict('spectate');
  assert.equal(getViewMode(), 'participate', '正证粘滞后不允许任何降级');
});

test('①-2 正证粘滞：0x3bc（纪元自增）同样粘滞，并压过身份判定 spectate', () => {
  newBattle();
  noteEpochForViewMode(nextEpoch(), 'starter');
  assert.equal(getViewMode(), 'participate', '0x3bc ⇒ participate');

  noteRoundClosed();
  noteRoundClosed();
  noteIdentityVerdict('spectate');
  assert.equal(getViewMode(), 'participate', '0x3bc 正证不被角标裁决的 spectate 盖掉（修复前的降级点）');
});

test('② 迟到单向升格：先落定 spectate，证据后到 ⇒ participate（不做反向降级）', () => {
  newBattle();
  noteRoundClosed();
  noteRoundClosed();
  assert.equal(getViewMode(), 'spectate', '收束 ≥2 且零正证 ⇒ spectate');

  noteEvidence0x130b();
  assert.equal(getViewMode(), 'participate', '迟到 0x130b ⇒ 单向升格为 participate');

  // 升格后再收束、再被身份判观战：都不回落（单向）。
  noteRoundClosed();
  noteIdentityVerdict('spectate');
  assert.equal(getViewMode(), 'participate', '升格后不再回落');
});

test('②-2 迟到单向升格：0x3bc 迟到同样只升不降', () => {
  newBattle();
  noteRoundClosed();
  noteRoundClosed();
  assert.equal(getViewMode(), 'spectate');

  noteEpochForViewMode(nextEpoch(), 'starter');
  assert.equal(getViewMode(), 'participate', '迟到 0x3bc ⇒ 升 participate');
  noteRoundClosed();
  assert.equal(getViewMode(), 'participate');
});

test('②-3 迟到单向升格（复核缺例）：角标裁决先判 spectate，0x3bc 后到 ⇒ 升格 participate', () => {
  newBattle();
  noteIdentityVerdict('spectate');
  assert.equal(getViewMode(), 'spectate', '角标裁决先落定 spectate');

  // 反序（0x3bc 迟到）：旧实现 identityVerdict 排在 0x3bc 之前 ⇒ 会一直停在 spectate，
  // AD-3 ① 要求正证压过身份判定 ⇒ 必须升格。
  noteEpochForViewMode(nextEpoch(), 'starter');
  assert.equal(getViewMode(), 'participate', '0x3bc 迟到 ⇒ 单向升格 participate');

  noteRoundClosed();
  assert.equal(getViewMode(), 'participate', '升格后再收束不回落');
});

test('③ 观战阈值：收束 0/1 次维持 unknown（不声明），≥2 次且零正证才 spectate', () => {
  newBattle();
  assert.equal(getViewMode(), 'unknown', '无证据 ⇒ unknown（面板不声明模式）');

  noteRoundClosed();
  assert.equal(getViewMode(), 'unknown', '1 次收束不足以判观战（保守，不误关功能）');

  noteRoundClosed();
  assert.equal(getViewMode(), 'spectate', '≥2 次收束 + 零正证 ⇒ spectate');
});

test('④ 换局复位：粘滞 / 收束计数 / 0x130b 证据都不跨局', () => {
  newBattle();
  noteEvidence0x130b();
  noteRoundClosed();
  noteRoundClosed();
  assert.equal(getViewMode(), 'participate');

  resetViewModeForNewBattle(); // 换局（本局无纪元自增 ⇒ 新局没有 0x3bc 证据）
  assert.equal(getViewMode(), 'unknown', '换局复位后回 unknown');
  assert.equal(getViewModeEvidence().saw0x130b, false, '0x130b 证据随局失效');

  // 新局重新满足观战判据：说明收束计数也归零（否则会立刻判 spectate）。
  noteRoundClosed();
  assert.equal(getViewMode(), 'unknown');
  noteRoundClosed();
  assert.equal(getViewMode(), 'spectate');
});

test('⑤ 身份直接判定（角标裁决 spectate）：已落定，不等收束阈值；可被正证单向升格', () => {
  newBattle();
  noteIdentityVerdict('spectate');
  assert.equal(getViewMode(), 'spectate', '角标裁决 = 观战唯一正面来源（ADR-225），不等收束 ≥2');

  noteEvidence0x130b();
  assert.equal(getViewMode(), 'participate', '正证到达 ⇒ 单向升格');

  resetViewModeForNewBattle();
  assert.equal(getViewMode(), 'unknown', '身份判定随局失效');
});

test('⑤-2 身份判定 unknown 不写入证据（二义 ≠ 判非参战）', () => {
  newBattle();
  noteIdentityVerdict('unknown');
  assert.equal(getViewMode(), 'unknown');
  assert.equal(getViewModeEvidence().identityVerdict, null);
});
