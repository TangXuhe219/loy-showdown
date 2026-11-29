/**
 * ADR-404 F：E1 三场景弹层的拒算文案必须如实（`pageModel.variantsUnavailableText` 纯函数）。
 *
 * 用户实机（2026-11-24）：「点敌方的闪燃不出现应对的伤害，反而出现：我方·打敌方出战
 * 暂无演算数据（wasm 未就绪或无会话）」。真实拒因 = 阵亡换人间隙出战位不可战
 *（引擎 `active pet not combatant`），与 wasm 就绪无关——旧文案失实。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { variantsUnavailableText } from '../src/overlay/pageModel.ts';

test('引擎原因码：阵亡换人间隙 / 出战位未就绪——不得说成 wasm 未就绪', () => {
  const gap = variantsUnavailableText('active pet not combatant');
  assert.match(gap, /阵亡换人间隙/);
  assert.doesNotMatch(gap, /wasm/);
  assert.match(variantsUnavailableText('no active pet'), /出战位未就绪/);
});

test('链路原因码：超时 / 发送失败 / wasm 不可用 / 空回包 / 引擎未给原因', () => {
  assert.match(variantsUnavailableText('timeout'), /4 秒/);
  assert.match(variantsUnavailableText('emit_failed'), /送达主窗/);
  assert.match(variantsUnavailableText('wasm_unavailable'), /wasm/);
  assert.match(variantsUnavailableText('empty_response'), /空结果/);
  assert.match(variantsUnavailableText('engine_rejected'), /未给出原因/);
});

test('未知 / 缺失原因：如实说未知，不编造', () => {
  assert.equal(variantsUnavailableText(null), '暂无演算数据（原因未知）');
  assert.equal(variantsUnavailableText(undefined), '暂无演算数据（原因未知）');
  assert.equal(variantsUnavailableText(''), '暂无演算数据（原因未知）');
  assert.equal(variantsUnavailableText('some_new_engine_reason'), '暂无演算数据（原因未知）');
});

test('各原因文案互不相同（不会两种原因显示同一句话）', () => {
  const reasons = [
    'active pet not combatant',
    'no active pet',
    'timeout',
    'emit_failed',
    'wasm_unavailable',
    'empty_response',
    'engine_rejected',
    null,
  ];
  const texts = new Set(reasons.map((r) => variantsUnavailableText(r)));
  assert.equal(texts.size, reasons.length);
});
