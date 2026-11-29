/**
 * ADR-351 P3 Batch C（2026-11-17）· PanelSnapshot/v2 浮窗消费视图容错测试。
 *
 * 覆盖「DTO 无快照键 / wasm error 形态 / 坏载荷」路径：normalizer（panelFromJson）
 * 必须返回 null 且访问器（activeHpLine 等）在 null 面前安全返回 null——浮窗消费链
 * （BattleHud/hudLayout/SkillPoolWindow）据此走 unknown 渲染（`—`/跳过），不崩、
 * 不回落本地推导副本（L1-016）。与 tests/panelReplayHarness.ts 的
 * `assistant_panel_snapshot → null` mock 口径互补（那是采集侧 v1 通道，本处是
 * 主窗 wasm v2 通道）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { activeHpLine, panelFromJson } from '../src/overlay/panelSnapshot.ts';

/** 最小可解析快照（v2 键齐全；数值与 panel_truth.rs golden 用例同源口径）。 */
function sampleSnapshot(): Record<string, unknown> {
  return {
    schema: 'panel_snapshot/v2',
    epoch: 1,
    turn: { value: 3, source: 'protocol', reason: null },
    my: {
      slots: [
        { slot: 1, hpLine: { value: '2层冻结/85/333', source: 'protocol', reason: null } },
        { slot: 2, hpLine: { value: '—', source: 'none', reason: 'hp_unavailable' } },
      ],
      activeSlot: { value: 1, source: 'protocol', reason: null },
      activeState: 'confirmed',
      displayCurrent: { value: 0, source: 'protocol', reason: null },
    },
    enemy: {
      slots: [
        { slot: 1, hpLine: { value: '4层冻结/15%/100%', source: 'protocol', reason: null } },
      ],
      activeSlot: { value: 1, source: 'protocol', reason: null },
      activeState: 'confirmed',
      displayCurrent: { value: 0, source: 'protocol', reason: null },
      speedLine: { value: '速 88~104', source: 'engine', reason: null },
      configRow: { value: { display: '?/?｜? ? ?', natureUp: null, natureDown: null, ivSlots: [] }, source: 'none', reason: 'config_unresolved' },
      revealed: { value: true, source: 'protocol', reason: null },
    },
    focus: { kind: 'followActive' },
    gaps: [],
    damageRatioLines: {
      value: [
        { name: '烈焰冲锋', text: '96~200?' },
        { name: '晒太阳', text: null },
      ],
      source: 'engine',
      reason: null,
    },
    damageHpMaxLines: {
      value: [{ name: '敌方大招', text: '72~104?' }],
      source: 'engine',
      reason: null,
    },
    rounds: {
      value: {
        roundNo: 3,
        cards: [
          { round: 3, current: false, lines: ['我方迪莫 使用了【火焰喷发】'] },
          { round: 4, current: true, lines: ['敌方乌拉塔 阵亡'] },
        ],
      },
      source: 'protocol',
      reason: null,
    },
    advisorLine: { value: null, source: 'none', reason: 'advisor_unavailable' },
  };
}

test('正常 v2 快照：字段解析齐整（B2/B3/B5/B6/B10 消费面）', () => {
  const view = panelFromJson(sampleSnapshot());
  assert.ok(view);
  assert.equal(view.schema, 'panel_snapshot/v2');
  assert.equal(view.enemySpeedLine, '速 88~104');
  assert.deepEqual(view.damageRatioLines, [
    { name: '烈焰冲锋', text: '96~200?' },
    { name: '晒太阳', text: null },
  ]);
  assert.equal(view.damageHpMaxLines?.length, 1);
  assert.equal(view.rounds?.cards[0].lines[0], '我方迪莫 使用了【火焰喷发】');
  assert.equal(view.rounds?.cards[1].current, true);
  assert.deepEqual(view.focus, { kind: 'followActive' });
});

test('DTO 无快照键（旧载荷）：panelFromJson(undefined/null) ⇒ null（unknown 渲染路径）', () => {
  assert.equal(panelFromJson(undefined), null);
  assert.equal(panelFromJson(null), null);
  assert.equal(panelFromJson({}), null);
  assert.equal(panelFromJson('not-an-object'), null);
  assert.equal(panelFromJson(42), null);
});

test('wasm error 形态：按快照缺席处理（禁止回落本地推导副本）', () => {
  assert.equal(panelFromJson({ error: 'invalid_input', detail: '...' }), null);
  assert.equal(panelFromJson({ error: 'serialize_failed' }), null);
});

test('非 panel_snapshot schema：拒收（契约键锁）', () => {
  assert.equal(panelFromJson({ schema: 'other/v1' }), null);
  assert.equal(panelFromJson({ schema: 123 }), null);
});

test('activeHpLine：displayCurrent 优先（0 基）→ activeSlot（1 基）回落', () => {
  const view = panelFromJson(sampleSnapshot())!;
  assert.equal(activeHpLine(view, 'my'), '2层冻结/85/333');
  assert.equal(activeHpLine(view, 'enemy'), '4层冻结/15%/100%');
  // displayCurrent 指向槽 2（下标 1）⇒ 取该槽 hpLine（缺证 `—` 也如实取）。
  const shifted = sampleSnapshot();
  (shifted.my as Record<string, unknown>).displayCurrent = { value: 1, source: 'protocol', reason: null };
  assert.equal(activeHpLine(panelFromJson(shifted), 'my'), '—');
  // displayCurrent 缺席 ⇒ activeSlot-1 回落。
  const noDc = sampleSnapshot();
  delete (noDc.my as Record<string, unknown>).displayCurrent;
  assert.equal(activeHpLine(panelFromJson(noDc), 'my'), '2层冻结/85/333');
});

test('activeHpLine：死者占位（-1）/ 越界 / 快照缺席 ⇒ null（渲染 `—`，不猜）', () => {
  const dead = sampleSnapshot();
  (dead.my as Record<string, unknown>).displayCurrent = { value: -1, source: 'engine', reason: null };
  assert.equal(activeHpLine(panelFromJson(dead), 'my'), null);
  const oob = sampleSnapshot();
  (oob.my as Record<string, unknown>).displayCurrent = { value: 9, source: 'engine', reason: null };
  assert.equal(activeHpLine(panelFromJson(oob), 'my'), null);
  assert.equal(activeHpLine(null, 'my'), null);
  assert.equal(activeHpLine(undefined, 'enemy'), null);
});

test('钉选焦点解析：pinned 槽域 1..=6，越界/坏侧别 ⇒ null', () => {
  const pinned = sampleSnapshot();
  pinned.focus = { kind: 'pinned', side: 'enemy', slot: 2 };
  assert.deepEqual(panelFromJson(pinned)?.focus, { kind: 'pinned', side: 'enemy', slot: 2 });
  const badSlot = sampleSnapshot();
  badSlot.focus = { kind: 'pinned', side: 'enemy', slot: 7 };
  assert.equal(panelFromJson(badSlot)?.focus, null);
  const badSide = sampleSnapshot();
  badSide.focus = { kind: 'pinned', side: 'ally', slot: 2 };
  assert.equal(panelFromJson(badSide)?.focus, null);
  const badKind = sampleSnapshot();
  badKind.focus = { kind: 'weird' };
  assert.equal(panelFromJson(badKind)?.focus, null);
});

test('坏行容错：rounds/damage 行内坏元素被滤除，不整面失效', () => {
  const dirty = sampleSnapshot();
  (dirty.rounds as Record<string, unknown>).value = {
    roundNo: 1,
    cards: [
      { round: 1, current: false, lines: ['正常行', 42, null, '另一行'] },
      'not-a-card',
    ],
  };
  const view = panelFromJson(dirty);
  assert.equal(view?.rounds?.cards.length, 1);
  assert.deepEqual(view?.rounds?.cards[0].lines, ['正常行', '另一行']);
  const dirtyDmg = sampleSnapshot();
  (dirtyDmg.damageRatioLines as Record<string, unknown>).value = [
    { name: 'A', text: '1~2' },
    'junk',
    { name: 'B' },
  ];
  const view2 = panelFromJson(dirtyDmg);
  assert.equal(view2?.damageRatioLines?.length, 2);
  assert.deepEqual(view2?.damageRatioLines?.[1], { name: 'B', text: null });
});
