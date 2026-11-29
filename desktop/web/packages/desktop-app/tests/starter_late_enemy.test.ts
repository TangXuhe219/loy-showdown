/**
 * ADR-404 C：首发分析「敌方名单后到」判定（`starterLateEnemy.ts` 纯函数）。
 *
 * 实机向量（UTC 2026-11-24）：0x3bc 只给敌方 5 只 [卡瓦重, 海枝枝, 音速犬, 恶魔狼, 古卷执政官]，
 * 第 6 只「黑猫巫师」13:05:30 才由 creature 揭示补入。旧实现以 5/6 出分析后不再更新。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  knownCount,
  mergeLateEnemyNames,
  newlyRevealedNames,
  slotNamesOf,
} from '../src/lib/starterLateEnemy.ts';

test('slotNamesOf：定长 6 槽，非字符串 / 空白 ⇒ null，非数组 ⇒ 全 null', () => {
  assert.deepEqual(slotNamesOf(['卡瓦重', ' 海枝枝 ', '', null, 42, '古卷执政官', '多余']), [
    '卡瓦重', '海枝枝', null, null, null, '古卷执政官',
  ]);
  assert.deepEqual(slotNamesOf(undefined), [null, null, null, null, null, null]);
  assert.deepEqual(slotNamesOf('黑猫巫师'), [null, null, null, null, null, null]);
});

const FIRST_FRAME = ['卡瓦重', '海枝枝', '音速犬', '恶魔狼', '古卷执政官'];
const AFTER_REVEAL = ['黑猫巫师', '卡瓦重', '海枝枝', '音速犬', '恶魔狼', '古卷执政官'];

test('实机向量：敌方 5/6 → 第 6 只后到 ⇒ 补全为 6/6，原有 5 个槽名原位保留', () => {
  // 分析所用名单（0x3bc 首帧 5 只，槽 0..4；槽 5 空）。
  const used = slotNamesOf(FIRST_FRAME);
  // creature 揭示后的协议名单：**槽序变了**——黑猫巫师排到槽 0，其余顺移。
  const merged = mergeLateEnemyNames(used, FIRST_FRAME, AFTER_REVEAL);
  assert.ok(merged, '已知名 5 → 6 必须构成后到');
  // 按名字填空位：新名字只有「黑猫巫师」，填进唯一空位（槽 5）。
  // 若按槽位对齐，槽 5 会取到协议槽 5 的「古卷执政官」⇒ 重复 + 漏掉新宠。
  assert.deepEqual(merged, [...FIRST_FRAME, '黑猫巫师']);
  assert.equal(knownCount(merged), 6);
  assert.deepEqual(newlyRevealedNames(used, merged), ['黑猫巫师']);
});

test('补全不是覆盖：已确认槽名（含用户手改）保留；用户改名不影响「后到」判定', () => {
  // 用户把槽 0 的协议昵称「协议昵称」手改成真名「真名」；槽 2 为空。
  const used = slotNamesOf(['真名', '海枝枝', null]);
  // 分析当时协议 = [协议昵称, 海枝枝]；现在协议多了「黑猫巫师」。
  const merged = mergeLateEnemyNames(used, ['协议昵称', '海枝枝'], ['协议昵称', '海枝枝', '黑猫巫师']);
  // 关键：协议原始昵称「协议昵称」不在已用名单里，但**不算后到**（协议前后比没有它）⇒ 不凭空多一只。
  assert.deepEqual(merged, ['真名', '海枝枝', '黑猫巫师', null, null, null]);
  assert.deepEqual(newlyRevealedNames(used, merged), ['黑猫巫师']);
  // 若协议名单没变（即使用户改过名）⇒ 不构成后到。
  assert.equal(mergeLateEnemyNames(used, ['协议昵称', '海枝枝'], ['协议昵称', '海枝枝']), null);
});

test('多个后到：按协议槽序依次填入空位，不重复', () => {
  const merged = mergeLateEnemyNames(slotNamesOf(['a', null, null]), ['a'], ['a', 'c', 'b', 'c']);
  assert.deepEqual(merged, ['a', 'c', 'b', null, null, null]);
});

test('不构成后到：同一组名单换序 / 协议反而更少 / 皆空', () => {
  assert.equal(mergeLateEnemyNames(slotNamesOf(FIRST_FRAME), FIRST_FRAME, [...FIRST_FRAME].reverse()), null);
  assert.equal(mergeLateEnemyNames(slotNamesOf(FIRST_FRAME), FIRST_FRAME, ['卡瓦重']), null);
  assert.equal(mergeLateEnemyNames(slotNamesOf([]), [], []), null);
});

test('协议有新名字但没有空位 ⇒ 不补（不猜该替换哪一格；视觉猜测名占位即此类）', () => {
  const used = slotNamesOf([...FIRST_FRAME, '视觉猜测名']);
  assert.equal(mergeLateEnemyNames(used, FIRST_FRAME, AFTER_REVEAL), null);
});

test('旧载荷无「分析当时协议名单」字段 ⇒ 视作空：当前协议全部算新名字，仍只填空位且不重复已知名', () => {
  // 槽序与已用名单不同（新宠在末位）：已知 5 个名字被过滤，只剩真正的新名字进空位。
  const merged = mergeLateEnemyNames(slotNamesOf(FIRST_FRAME), undefined, [...FIRST_FRAME, '黑猫巫师']);
  assert.deepEqual(merged, [...FIRST_FRAME, '黑猫巫师']);
  // 新宠排在协议首位时同样只补它一个。
  assert.deepEqual(mergeLateEnemyNames(slotNamesOf(FIRST_FRAME), undefined, AFTER_REVEAL), [...FIRST_FRAME, '黑猫巫师']);
});
