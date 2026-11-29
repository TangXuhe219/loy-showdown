/**
 * 侧别解析契约测试（ADR-336 · 2026-11-10 实机「零动效」事故回归）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-side-of-pet.test.ts
 *
 * 事故根因：引擎事件里的精灵 id 是 `名字_槽位`（snapshot.rs `format!("{}_{}", name, i)`），
 * 而 UI 状态视图只给 `instance_id`（数字）。按一种口径建表 ⇒ 事件全部判不出侧别 ⇒ 整场零动效。
 * 本测试锁两件事：**两种口径都能判**、判不出时返回 null（不猜成敌方）。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildSideOfPet } from '../src/components/battle/motion/battleSideOfPet.ts';

const myPets = [
  { id: '101', name: '雷伊' },
  { id: '102', name: '水灵' },
];
const oppPets = [
  { id: '201', name: '熔岩兽' },
  { id: '202', name: '风鹰' },
];

test('状态视图 id（instance_id 字符串）可判侧别', () => {
  const of = buildSideOfPet(myPets, oppPets);
  assert.ok(of);
  assert.equal(of('101'), 'my');
  assert.equal(of('201'), 'opp');
});

test('引擎事件 id（名字_槽位）也可判侧别 —— 这条是零动效事故的回归锁', () => {
  const of = buildSideOfPet(myPets, oppPets);
  assert.ok(of);
  assert.equal(of('雷伊_0'), 'my', '我方 0 号位事件必须判成 my');
  assert.equal(of('水灵_1'), 'my');
  assert.equal(of('熔岩兽_0'), 'opp');
  assert.equal(of('风鹰_1'), 'opp');
});

test('判不出 ⇒ null（不猜成敌方）', () => {
  const of = buildSideOfPet(myPets, oppPets);
  assert.ok(of);
  assert.equal(of('不存在的精灵_0'), null);
  assert.equal(of(''), null);
});

test('两侧都空 ⇒ undefined（调用方据此跳过整场动效，不起定时器）', () => {
  assert.equal(buildSideOfPet([], []), undefined);
});

// ── 2026-11-11：镜像冲突与玩家 id 消歧（左右互搏接入时收紧） ──────────────────

test('镜像对局同名同槽位 ⇒ 冲突判不出 null（不按后写覆盖猜一侧）', () => {
  // 左右互搏常用同一阵容互打：两边都有「雷伊」在 0 号位 ⇒ `雷伊_0` 无法归属。
  const mirror = [
    { id: '101', name: '雷伊' },
    { id: '102', name: '水灵' },
  ];
  const of = buildSideOfPet(mirror, mirror.map((p) => ({ ...p, id: `e${p.id}` })));
  assert.ok(of);
  assert.equal(of('雷伊_0'), null, '同名同槽位跨侧冲突必须判不出，不得猜成先/后登记的一侧');
  assert.equal(of('水灵_1'), null);
  // 状态视图 id 不冲突（instance_id 各自独立）⇒ 仍可判。
  assert.equal(of('101'), 'my');
  assert.equal(of('e102'), 'opp');
});

test('事件带 player_id ⇒ 按 playerSides 判（镜像局也能消歧）', () => {
  const mirror = [{ id: '101', name: '雷伊' }];
  const of = buildSideOfPet(mirror, mirror.map((p) => ({ ...p, id: `e${p.id}` })), {
    playerSides: { p1: 'my', p2: 'opp' },
  });
  assert.ok(of);
  assert.equal(of('雷伊_0', 'p2'), 'opp', 'skill_used/faint/switch 等事件自带 player_id，是无歧义证据');
  assert.equal(of('雷伊_0', 'p1'), 'my');
  assert.equal(of('雷伊_0'), null, '不带 player_id 时镜像冲突仍判不出（damage/status_tick 的诚实降级）');
});

test('回放真值舞台无真实槽位：名字_任意槽位按名字兜底（首回合常见）', () => {
  // 回放无影子帧时舞台用 truth 的 HP 名字构造，数组下标 ≠ 协议槽位；
  // 事件里的 `名字_3` 不应因舞台只注册了 `名字_0` 而整条判不出。
  const of = buildSideOfPet(
    [{ id: 'truth-0-雷伊', name: '雷伊' }],
    [{ id: 'truth-0-熔岩兽', name: '熔岩兽' }],
  );
  assert.ok(of);
  assert.equal(of('雷伊_3'), 'my');
  assert.equal(of('熔岩兽_5'), 'opp');
  assert.equal(of('不存在的精灵_3'), null);
});
