/**
 * ADR-291 单测：野怪卡载荷解析、性格三态展示与格式化。
 *
 * 运行：`cd desktop/web/packages/desktop-app && node --test tests/*.test.ts`
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatGender,
  formatHeight,
  formatNature,
  formatPercent,
  formatVoice,
  formatWeight,
  parseWildUnits,
} from '../src/lib/wildEncounter.ts';

const NAMES = { 11: '聪明', 26: '沉默', 30: '踏实' };

test('已知性格与未定性格都按契约解析', () => {
  const units = parseWildUnits(
    JSON.stringify({
      current: [
        {
          name: '龙棋士', confId: 9006, level: 38, natureId: 26, natureState: 'known', natureReason: null,
          rawNature: 26, variant: false, mutation: 0, blood: 6, gender: 1, heightPercent: 40, weightPercent: 52,
          heightCm: 72, weightG: 45858, voice: -49, maxHp: 164,
        },
        {
          name: '罗隐', confId: 3016, level: 50, natureId: null, natureState: 'unknown', natureReason: 'wild_placeholder',
          rawNature: 30, variant: false, mutation: 0, blood: 6, gender: 2, heightPercent: 86, weightPercent: 83,
          heightCm: 203, weightG: 302462, voice: -15, maxHp: 343,
        },
      ],
      previous: [],
    }),
  );
  assert.equal(units?.current.length, 2);
  assert.equal(units?.current[0].natureState, 'known');
  assert.equal(units?.current[0].natureId, 26);
  assert.equal(units?.current[1].natureState, 'unknown');
  assert.equal(units?.current[1].natureId, null);
  assert.equal(units?.current[1].rawNature, 30);
  assert.equal(units?.current[1].maxHp, 343);
});

test('变种待核对：既标记变种，也保留原始协议值', () => {
  const units = parseWildUnits(
    JSON.stringify({
      current: [],
      previous: [
        {
          name: '翼龙', confId: 410206, level: 40, natureId: 11, natureState: 'known', natureReason: null,
          rawNature: 11, variant: true, mutation: 4, blood: 23, gender: 1, heightPercent: 100, weightPercent: 53,
          heightCm: 266, weightG: 253198, voice: -41, maxHp: 240,
        },
      ],
    }),
  );
  assert.equal(units?.previous[0].variant, true);
  assert.equal(units?.previous[0].natureState, 'known');
  assert.equal(units?.previous[0].natureId, 11);
  assert.equal(units?.current.length, 0);
});

test('两块空数组是清空信号，坏载荷返回 null 不当清空', () => {
  assert.deepEqual(parseWildUnits('{"current":[],"previous":[]}'), { current: [], previous: [] });
  assert.equal(parseWildUnits('not json'), null);
  assert.equal(parseWildUnits('[]'), null);
  assert.equal(parseWildUnits('{"a":1}'), null);
});

test('缺失字段保持 null/默认态，不补猜测值', () => {
  const units = parseWildUnits(JSON.stringify({ current: [{ confId: 3014 }], previous: [] }));
  assert.deepEqual(units?.current[0], {
    name: null,
    confId: 3014,
    level: null,
    natureId: null,
    natureState: 'unknown',
    natureReason: null,
    rawNature: null,
    variant: false,
    mutation: null,
    blood: null,
    gender: null,
    heightPercent: null,
    weightPercent: null,
    heightCm: null,
    weightG: null,
    voice: null,
    maxHp: null,
  });
});

test('性格三态文案：known 名字 / suspect 名字（待核对）/ unknown 未定', () => {
  assert.equal(formatNature({ natureState: 'known', natureId: 26, rawNature: 26 }, NAMES, '待核对'), '沉默');
  assert.equal(formatNature({ natureState: 'suspect', natureId: null, rawNature: 11 }, NAMES, '待核对'), '聪明（待核对）');
  assert.equal(formatNature({ natureState: 'unknown', natureId: null, rawNature: 30 }, NAMES, '待核对'), null);
  assert.equal(formatNature({ natureState: 'suspect', natureId: null, rawNature: null }, NAMES, '待核对'), null);
});

test('性别符号与百分位格式化', () => {
  assert.equal(formatGender(1), '♂');
  assert.equal(formatGender(2), '♀');
  assert.equal(formatGender(null), null);
  assert.equal(formatGender(0), null);
  assert.equal(formatPercent(83), '83%');
  assert.equal(formatPercent(null), null);
});

test('身高体重声音按协议单位格式化', () => {
  assert.equal(formatHeight(75), '0.75m');
  assert.equal(formatHeight(203), '2.03m');
  assert.equal(formatHeight(200), '2m', '尾零不补');
  // 同类工具 5.1 口径：两位小数、截断不四舍五入
  assert.equal(formatWeight(47454), '47.45kg');
  assert.equal(formatWeight(765), '0.76kg');
  assert.equal(formatWeight(45000), '45.00kg');
  assert.equal(formatWeight(253198), '253.19kg', '截断（四舍五入会是 253.20）');
  assert.equal(formatWeight(302462), '302.46kg');
  assert.equal(formatVoice(46), '+46dB');
  assert.equal(formatVoice(-15), '-15dB');
  assert.equal(formatVoice(0), '0dB');
  assert.equal(formatHeight(null), null);
  assert.equal(formatWeight(null), null);
  assert.equal(formatVoice(null), null);
});
