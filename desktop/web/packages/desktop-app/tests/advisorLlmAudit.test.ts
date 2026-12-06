/**
 * ADR-460 D7：LLM 讲解审计纯函数单测（判定优先级 + 审计行渲染）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLlmDecision, formatLlmAuditLine, type LlmDecisionInput } from '../src/lib/advisorLlmAudit.ts';

const base: LlmDecisionInput = {
  sectionMounted: true,
  cardCollapsed: false,
  mode: 'explain',
  profile: 'yes',
  adviceState: 'ok',
};

test('classifyLlmDecision：全部满足 ⇒ eligible / reason=null', () => {
  assert.deepEqual(classifyLlmDecision(base), { outcome: 'eligible', reason: null });
  assert.deepEqual(classifyLlmDecision({ ...base, adviceState: 'none' }), {
    outcome: 'eligible',
    reason: null,
  });
});

test('classifyLlmDecision：cardCollapsed 优先于其它所有原因', () => {
  const verdict = classifyLlmDecision({
    sectionMounted: false,
    cardCollapsed: true,
    mode: 'local',
    profile: 'no',
    adviceState: 'unavailable',
  });
  assert.deepEqual(verdict, { outcome: 'skipped', reason: 'card_hidden' });
});

test('classifyLlmDecision：!sectionMounted ⇒ tab_hidden（先于 mode/profile）', () => {
  assert.deepEqual(
    classifyLlmDecision({ ...base, sectionMounted: false, mode: 'local', profile: 'no' }),
    { outcome: 'skipped', reason: 'tab_hidden' },
  );
});

test('classifyLlmDecision：mode=local ⇒ mode_local', () => {
  assert.deepEqual(classifyLlmDecision({ ...base, mode: 'local', profile: 'no' }), {
    outcome: 'skipped',
    reason: 'mode_local',
  });
});

test("classifyLlmDecision：profile!=='yes'（no / loading）⇒ no_profile", () => {
  assert.deepEqual(classifyLlmDecision({ ...base, profile: 'no' }), {
    outcome: 'skipped',
    reason: 'no_profile',
  });
  assert.deepEqual(classifyLlmDecision({ ...base, profile: 'loading' }), {
    outcome: 'skipped',
    reason: 'no_profile',
  });
});

test('classifyLlmDecision：adviceState=unavailable ⇒ state_not_ok', () => {
  assert.deepEqual(classifyLlmDecision({ ...base, adviceState: 'unavailable' }), {
    outcome: 'skipped',
    reason: 'state_not_ok',
  });
});

test('formatLlmAuditLine：null/undefined ⇒ -，数字原样', () => {
  assert.equal(
    formatLlmAuditLine('decision', [
      ['seq', 12],
      ['reason', null],
      ['detail', undefined],
    ]),
    'kind=decision seq=12 reason=- detail=-',
  );
  assert.equal(formatLlmAuditLine('outcome', []), 'kind=outcome');
});

test('formatLlmAuditLine：字符串空白折叠为单个 _', () => {
  assert.equal(
    formatLlmAuditLine('outcome', [['detail', '  a   b\n c\t d  ']]),
    'kind=outcome detail=_a_b_c_d_',
  );
});

test('formatLlmAuditLine：超 80 字符截断（按折叠后长度）', () => {
  const long = 'x'.repeat(100);
  assert.equal(
    formatLlmAuditLine('outcome', [['detail', long]]),
    `kind=outcome detail=${'x'.repeat(80)}`,
  );
  const spaced = `${'y '.repeat(60)}end`; // 120 字符，折叠后 61 个 y_… 超 80
  const rendered = formatLlmAuditLine('outcome', [['detail', spaced]]);
  assert.equal(rendered.length, 'kind=outcome detail='.length + 80);
});
