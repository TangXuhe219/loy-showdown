/**
 * 用户口径（2026-12-01）守卫：敌方奉献区按「常见技能前 10 是否含奉献消费技」判定。
 *
 * 背景：ADR-404 D 原用「学习面可能携带」⇒ 敌方几乎恒亮空奉献区；用户拍板改成
 * 训练参考 `scenes.pvp.skills` 的携带样本前 10 ∩ 引擎消费技名单（啃咬 / 虫群）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  sideDevotionHitByCommonSkills,
  topCommonSkillNames,
} from '../src/lib/devotionRelevance.ts';

test('常见技能前 10：按携带样本计数降序，同计数按名称升序', () => {
  const usage = [
    { name: '飞断', count: 900 },
    { name: '虫群', count: 1200 },
    { name: '恐吓', count: 900 },
    { name: '啃咬', count: 300 },
  ];
  assert.deepEqual(topCommonSkillNames(usage, 3), ['虫群', '恐吓', '飞断']);
  // 全量（不足 10）：稳定降序。
  assert.deepEqual(topCommonSkillNames(usage, 10), ['虫群', '恐吓', '飞断', '啃咬']);
});

test('常见技能前 10：零计数/无名条目剔除；缺数据返回空数组（不猜）', () => {
  assert.deepEqual(
    topCommonSkillNames([{ name: '虫群', count: 0 }, { name: '', count: 5 }, { name: '啃咬', count: 3 }], 10),
    ['啃咬'],
  );
  assert.deepEqual(topCommonSkillNames(null, 10), []);
  assert.deepEqual(topCommonSkillNames([], 10), []);
});

test('只有前 10 内的消费技算命中（第 11 名不算）', () => {
  const usage = Array.from({ length: 11 }, (_, i) => ({
    name: i === 10 ? '虫群' : `技能${i + 1}`,
    count: 1000 - i,
  }));
  const top10 = topCommonSkillNames(usage, 10);
  assert.equal(top10.includes('虫群'), false, '第 11 名不应进入前 10');
  const top11 = topCommonSkillNames(usage, 11);
  assert.equal(top11.includes('虫群'), true);
});

test('一侧队伍：任一精灵前 10 含啃咬/虫群 ⇒ 命中；都无 ⇒ 不显示', () => {
  const consumers = ['啃咬', '虫群'];
  const hit = sideDevotionHitByCommonSkills(
    [
      { pet: '甲', commonSkills: ['飞断', '恐吓'] },
      { pet: '乙', commonSkills: ['水炮', '虫 群'] }, // 空白归一
    ],
    consumers,
  );
  assert.deepEqual(hit, { pet: '乙', name: '虫 群' });

  const miss = sideDevotionHitByCommonSkills(
    [
      { pet: '甲', commonSkills: ['飞断', '恐吓'] },
      { pet: '乙', commonSkills: ['水炮', '离子震荡'] },
    ],
    consumers,
  );
  assert.equal(miss, null);
});

test('消费技名单不可用（旧包/引擎未导出）⇒ 不判定，不猜', () => {
  assert.equal(
    sideDevotionHitByCommonSkills([{ pet: '甲', commonSkills: ['虫群'] }], null),
    null,
  );
  assert.equal(
    sideDevotionHitByCommonSkills([{ pet: '甲', commonSkills: ['虫群'] }], []),
    null,
  );
});
