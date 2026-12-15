import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bloodlineAtSlot,
  bloodlineFromElement,
  bloodlineFromSpecFields,
  creatureSlotLookup,
} from '../src/lib/protocolBloodline.ts';

test('协议 bloodElement → 引擎血脉规格：系别/首领/特殊血脉/空值', () => {
  assert.equal(bloodlineFromElement('fire'), 'type:fire');
  assert.equal(bloodlineFromElement('leader'), 'leader');
  assert.equal(bloodlineFromElement('strange'), 'type:strange');
  assert.equal(bloodlineFromElement(''), null);
  assert.equal(bloodlineFromElement(null), null);
  assert.equal(bloodlineFromElement(undefined), null);
});

test('快照血脉字段 → 规格：leader / type+element / 缺失或非法 → null', () => {
  assert.equal(bloodlineFromSpecFields('leader', null), 'leader');
  assert.equal(bloodlineFromSpecFields('type', 'fire'), 'type:fire');
  assert.equal(bloodlineFromSpecFields('type', ''), null);
  assert.equal(bloodlineFromSpecFields('type', null), null);
  assert.equal(bloodlineFromSpecFields(null, 'fire'), null);
  assert.equal(bloodlineFromSpecFields('unknown', 'fire'), null);
});

test('簇定槽：揭示序 ≠ 槽序（ADR-364）；供给簇落 6..8 不入名单槽', () => {
  const list = [
    { clusterId: 402, tag: 'slot1' },
    { clusterId: 401, tag: 'slot0' },
    { clusterId: 404, tag: 'slot3' },
    { clusterId: 407, tag: 'supply0' },
  ];
  const { at } = creatureSlotLookup(list);
  assert.equal(at(0)?.tag, 'slot0');
  assert.equal(at(1)?.tag, 'slot1');
  assert.equal(at(2), undefined);
  assert.equal(at(3)?.tag, 'slot3');
  assert.equal(at(6)?.tag, 'supply0');
});

test('无簇旧壳回退数组序；混合缺簇块不入图（不猜）', () => {
  const legacy = [{ tag: 'a' }, { tag: 'b' }];
  assert.equal(creatureSlotLookup(legacy).at(1)?.tag, 'b');
  const mixed = [{ clusterId: 2, tag: 'slot1' }, { tag: 'noCluster' }, { clusterId: 4, tag: 'slot3' }];
  assert.equal(creatureSlotLookup(mixed).at(0), undefined);
  assert.equal(creatureSlotLookup(mixed).at(1)?.tag, 'slot1');
  assert.equal(creatureSlotLookup(mixed).at(3)?.tag, 'slot3');
});

test('按槽取 f47 血脉：我方 401 段与敌方 1 段同口径；缺槽/越界 null', () => {
  const my = [
    { clusterId: 402, bloodElement: 'water' },
    { clusterId: 401, bloodElement: 'leader' },
  ];
  assert.deepEqual(
    [0, 1, 2, 5, 6].map((s) => bloodlineAtSlot(my, s)),
    ['leader', 'type:water', null, null, null],
  );
  const enemy = [
    { clusterId: 3, bloodElement: 'strange' },
    { clusterId: 1, bloodElement: 'fire' },
  ];
  assert.equal(bloodlineAtSlot(enemy, 0), 'type:fire');
  assert.equal(bloodlineAtSlot(enemy, 2), 'type:strange');
  assert.equal(bloodlineAtSlot(null, 0), null);
});
