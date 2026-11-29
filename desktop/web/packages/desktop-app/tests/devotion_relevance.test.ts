/**
 * ADR-404 D：推断页奉献面板显隐判据（`devotionRelevance.ts` 纯函数）。
 *
 * 用户口径：「只有队伍里的精灵有奉献相关的特性或技能（观测或可能携带都算）才呈现」。
 * 名单由引擎导出，测试里的名单只是夹具——断言的是**匹配逻辑**，不是名单内容
 *（名单内容的锁定测试在 Rust `rule_export::tests::devotion_related_names_are_locked`）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeDevotionHit,
  devotionHitOf,
  normalizeRuleName,
  sideDevotionHit,
} from '../src/lib/devotionRelevance.ts';
import type { DevotionRelatedNames } from '../src/lib/devotionRelevance.ts';

// 夹具名单（形状同引擎导出；不代表真实名单）。
const NAMES: DevotionRelatedNames = {
  skills: ['虫群过境', '假寐', '虫茧', '飞断', '捆缚', '振翅', '夏蛰'],
  traits: ['振奋虫心'],
};

test('名单不可用 ⇒ null（不猜、不回退成自备名单）', () => {
  const facts = { carried: ['飞断'], traits: ['振奋虫心'], learnset: ['虫茧'] };
  assert.equal(devotionHitOf('铠甲虫', facts, null), null);
  assert.equal(devotionHitOf('铠甲虫', facts, undefined), null);
  assert.equal(devotionHitOf('铠甲虫', facts, { skills: [], traits: [] }), null);
  assert.equal(sideDevotionHit([{ pet: '铠甲虫', facts }], null), null);
});

test('三类证据任一命中即相关：观测携带 / 特性 / 学习面（可能携带）', () => {
  assert.deepEqual(devotionHitOf('音速犬', { carried: [], traits: [], learnset: [] }, NAMES), null);
  assert.deepEqual(
    devotionHitOf('花衣蝶', { carried: ['风墙', '飞断'], traits: [], learnset: [] }, NAMES),
    { via: 'carried', pet: '花衣蝶', name: '飞断' },
  );
  assert.deepEqual(
    devotionHitOf('铠甲虫', { carried: ['风墙'], traits: ['坚韧铠甲', '振奋虫心'], learnset: [] }, NAMES),
    { via: 'trait', pet: '铠甲虫', name: '振奋虫心' },
  );
  assert.deepEqual(
    devotionHitOf('陨星虫', { carried: ['撞击'], traits: ['捉迷藏'], learnset: ['撞击', '虫茧'] }, NAMES),
    { via: 'learnset', pet: '陨星虫', name: '虫茧' },
  );
});

test('同一只精灵多类命中时取最硬证据（观测携带 > 特性 > 学习面）', () => {
  const facts = { carried: ['捆缚'], traits: ['振奋虫心'], learnset: ['虫茧', '夏蛰'] };
  assert.equal(devotionHitOf('x', facts, NAMES)?.via, 'carried');
  assert.equal(devotionHitOf('x', { ...facts, carried: [] }, NAMES)?.via, 'trait');
  assert.equal(devotionHitOf('x', { ...facts, carried: [], traits: [] }, NAMES)?.via, 'learnset');
});

test('一侧队伍：任一精灵命中即相关，并取全队最硬的证据', () => {
  const none = { pet: '花衣蝶', facts: { carried: ['风墙'], traits: ['蝶舞'], learnset: ['风墙', '撞击'] } };
  const byLearnset = { pet: '陨星虫', facts: { carried: [], traits: [], learnset: ['虫茧'] } };
  const byTrait = { pet: '铠甲虫', facts: { carried: [], traits: ['振奋虫心'], learnset: [] } };
  const byCarried = { pet: '恶魔红钻', facts: { carried: ['飞断'], traits: [], learnset: [] } };
  assert.equal(sideDevotionHit([none], NAMES), null);
  assert.deepEqual(sideDevotionHit([none, byLearnset], NAMES), {
    via: 'learnset', pet: '陨星虫', name: '虫茧',
  });
  assert.deepEqual(sideDevotionHit([none, byLearnset, byTrait], NAMES), {
    via: 'trait', pet: '铠甲虫', name: '振奋虫心',
  });
  assert.deepEqual(sideDevotionHit([byLearnset, none, byCarried, byTrait], NAMES), {
    via: 'carried', pet: '恶魔红钻', name: '飞断',
  });
  // 空队伍。
  assert.equal(sideDevotionHit([], NAMES), null);
});

test('比对口径：去空白后精确相等；不做子串 / 繁简猜测', () => {
  assert.equal(normalizeRuleName(' 虫群 过境 '), '虫群过境');
  assert.ok(devotionHitOf('x', { carried: [' 飞断 '], traits: [], learnset: [] }, NAMES));
  // 子串不算（「飞断·强化」≠「飞断」）。
  assert.equal(devotionHitOf('x', { carried: ['飞断·强化'], traits: [], learnset: [] }, NAMES), null);
  // 「应对！飞断」是展示变体名，调用方须先归一；本函数不猜。
  assert.equal(devotionHitOf('x', { carried: ['应对！飞断'], traits: [], learnset: [] }, NAMES), null);
});

test('证据文案', () => {
  assert.equal(describeDevotionHit({ via: 'trait', pet: 'a', name: '振奋虫心' }), '特性「振奋虫心」');
  assert.equal(describeDevotionHit({ via: 'carried', pet: 'a', name: '飞断' }), '携带「飞断」');
  assert.equal(describeDevotionHit({ via: 'learnset', pet: 'a', name: '虫茧' }), '可学「虫茧」');
});
