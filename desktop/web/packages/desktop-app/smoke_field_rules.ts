/**
 * 战场字段格式闸门冒烟（CORR-RECOG-023 用户口径四规则，2026-10-12）：
 * ①ally_hp_percent 必定「数字/数字」→ NCC 等位数对半拆（救活被 >4 位闸全拒的完整读数）；
 * ②enemy_hp_percent 必定「数字%」→ 0..100 闸（既有 parseDigitPercent，回归锁定）；
 * ③能量 = ★徽章 + 数字（通常 0..10）→ NCC >10 拒绝（★匹配成数字前缀家族 13/44）、
 *   OCR 0..99 容忍（★渲染为汉字不污染数字串，「食10」→10）；
 * ④伤害 = 数字 或「- -」占位 → 占位不入 skillDamages（既有 >0 过滤，回归锁定）。
 */
import * as assert from 'node:assert';
import {
  parseFieldFromResults,
  parseHpPairFromDigits,
  parseEnergyFromDigits,
  parseEnergyFromText,
} from './src/lib/battleFieldRecognition';
import type { RecognitionPreviewResult } from './src/lib/recognitionPreview';

// ── 规则①：我方 HP NCC 对半拆 ──
assert.strictEqual(parseHpPairFromDigits('447447'), 447, '等位数拼接 447447 → 447/447 → 当前值 447');
assert.strictEqual(parseHpPairFromDigits('34245'), null, '奇数位（34/245 跨数量级）拆分点不明 → 拒绝回落 OCR');
assert.strictEqual(parseHpPairFromDigits('447'), 447, '≤4 位单侧读数（分子概率高）→ 沿用旧口径接受');
assert.strictEqual(parseHpPairFromDigits('12345678'), 1234, '8 位等分 1234/5678 → 1234');
assert.strictEqual(parseHpPairFromDigits('123456789'), null, '9 位以上污染连串 → 拒绝');
assert.strictEqual(parseHpPairFromDigits(undefined), null, 'NCC 缺席 → null（OCR 兜底）');
assert.strictEqual(parseHpPairFromDigits('7416'), 7416, '4 位边界（单侧完整读数）→ 接受');

// ── 规则③：能量两路闸门 ──
assert.strictEqual(parseEnergyFromDigits('10'), 10, 'NCC 正常 10');
assert.strictEqual(parseEnergyFromDigits('7'), 7, 'NCC 正常 7');
assert.strictEqual(parseEnergyFromDigits('0'), 0, 'NCC 正常 0');
assert.strictEqual(parseEnergyFromDigits('13'), null, 'NCC 13（★→1 前缀污染家族）→ 拒绝');
assert.strictEqual(parseEnergyFromDigits('44'), null, 'NCC 44（★/星槽污染家族）→ 拒绝');
assert.strictEqual(parseEnergyFromDigits(undefined), null, 'NCC 缺席 → null');
assert.strictEqual(parseEnergyFromText('食10'), 10, 'OCR ★→食 不污染数字串 → 10');
assert.strictEqual(parseEnergyFromText('会10'), 10, 'OCR ★→会 → 10');
assert.strictEqual(parseEnergyFromText('☆7'), 7, 'OCR ☆7 → 7');
assert.strictEqual(parseEnergyFromText('11'), 11, 'OCR 11（用户口径：极少数 >10 真实局）→ 容忍');
assert.strictEqual(parseEnergyFromText(''), null, 'OCR 空 → null');

// ── 端到端：parseFieldFromResults 消费两路闸门 ──
function row(regionId: string, recognizedText?: string): RecognitionPreviewResult {
  return {
    regionId,
    regionName: regionId,
    type: 'text' as const,
    recognizedText,
    confidence: 1,
    success: true,
  };
}

const r1 = parseFieldFromResults(
  [
    row('ally_hp_percent', '447/447'),
    row('ally_pet_energy', '食10'),
    row('enemy_hp_percent', '55%'),
    row('enemy_pet_energy', ''),
    row('skill_1_name', '撕咬'),
    row('skill_1_damage', '- -'),
    row('skill_2_name', '火花'),
    row('skill_2_damage', '120'),
  ],
  { scene: 'battle', digitValues: { ally_hp_percent: '447447', ally_pet_energy: '44', enemy_hp_percent: '55' } },
);
assert.strictEqual(r1.myHp, 447, '端到端：NCC 对半拆优先，OCR 兜底不触发');
assert.strictEqual(r1.myEnergy, 10, '端到端：NCC 44 被拒 → OCR「食10」兜底 → 10');
assert.strictEqual(r1.enemyHpPercent, 55, '端到端：敌方 NCC 55 → 55');
assert.strictEqual(r1.enemyEnergy, null, '端到端：双路全缺 → null');

const r2 = parseFieldFromResults(
  [row('ally_hp_percent', '52/514'), row('enemy_hp_percent', '100%')],
  { scene: 'battle' },
);
assert.strictEqual(r2.myHp, 52, '端到端：纯 OCR 路径「52/514」→ 当前值 52');
assert.strictEqual(r2.enemyHpPercent, 100, '端到端：纯 OCR 路径「100%」→ 100');

console.log('smoke_field_rules: 18 断言全过 ✓');
