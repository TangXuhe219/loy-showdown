/**
 * ADR-456 P0：技能文案 → 本次新增异常层数（估算）单测。
 * 覆盖：基础、应对「改为/额外」、连击、毒印、条件性额外、转化类不可解析。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSkillStatusDelta, statusDeltaForView } from '../src/lib/skillStatusDelta.ts';

test('基础施加：引燃 10 层灼烧', () => {
  const d = parseSkillStatusDelta('敌方获得10层<desc_id=1002>灼烧</>。');
  assert.deepEqual(d?.base, { burn: 10 });
  assert.equal(d?.counter, undefined);
});

test('应对「改为」：剧毒 3 → 8 层中毒', () => {
  const d = parseSkillStatusDelta(
    '敌方获得3层<desc_id=1001>中毒</>，<desc_id=1017>应对防御</>：改为获得8层。',
  );
  assert.deepEqual(d?.base, { poison: 3 });
  assert.deepEqual(d?.counter, { poison: 8 });
});

test('应对「额外」：冰点 5 → 10 层冻结', () => {
  const d = parseSkillStatusDelta(
    '敌方获得5层<desc_id=1004>冻结</>，<desc_id=1017>应对防御</>：额外获得5层。',
  );
  assert.deepEqual(d?.base, { freeze: 5 });
  assert.deepEqual(d?.counter, { freeze: 10 });
});

test('仅应对分支：冰墙只有应对攻击成功才给 2 层冻结', () => {
  const d = parseSkillStatusDelta(
    '减伤80%，<desc_id=1016>应对攻击</>：敌方获得2层<desc_id=1004>冻结</>。',
  );
  assert.deepEqual(d?.base, {});
  assert.deepEqual(d?.counter, { freeze: 2 });
});

test('连击：连续毒针 2 连击 × 每次 1 层 = 2 层', () => {
  const d = parseSkillStatusDelta(
    '造成物伤，2连击，每次连击使敌方获得1层<desc_id=1001>中毒</>。',
  );
  assert.deepEqual(d?.base, { poison: 2 });
});

test('毒印与中毒分开：1014 只算毒印', () => {
  const d = parseSkillStatusDelta('敌方获得1层<desc_id=1014>中毒印记</>。');
  assert.deepEqual(d?.base, { poisonMark: 1 });
});

test('条件性额外不并入基础：星火只取首个 8 层', () => {
  const d = parseSkillStatusDelta(
    '敌方获得8层<desc_id=1002>灼烧</>，若上回合双方有精灵使用光系技能，敌方额外获得12层<desc_id=1002>灼烧</>。',
  );
  assert.deepEqual(d?.base, { burn: 8 });
});

test('转化/翻倍/附加类不解析（P1 完整引擎）', () => {
  assert.equal(parseSkillStatusDelta('使敌方身上的灼烧翻倍，并触发1次灼烧伤害。'), null);
  assert.equal(parseSkillStatusDelta('携带的攻击技能获得附加中毒3。'), null);
  assert.equal(parseSkillStatusDelta('若敌方有冻结，本次技能威力+60。'), null);
  assert.equal(parseSkillStatusDelta(null), null);
});

test('分支选择：应对视图取 counter，未应对取 base', () => {
  const d = parseSkillStatusDelta(
    '敌方获得5层<desc_id=1004>冻结</>，<desc_id=1017>应对防御</>：额外获得5层。',
  );
  assert.deepEqual(statusDeltaForView(d, true), { freeze: 10 });
  assert.deepEqual(statusDeltaForView(d, false), { freeze: 5 });
});
