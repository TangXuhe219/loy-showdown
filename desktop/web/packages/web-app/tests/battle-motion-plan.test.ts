/**
 * 对战动效计划分支表测试（ADR-336 / ADR-373）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-motion-plan.test.ts
 *
 * 测的是**口径**而不是观感：
 * - 每个协议事件都有确定动作（不留「未知就不动」的暗坑）；
 * - 无事件 / 全被降级 ⇒ 空计划（调用方不白起定时器）；
 * - reducedMotion 下位移/震屏/闪白整类消失，**浮字保留**（读数不能降级掉）；
 * - 侧别无法判定时不产出动作（不猜）；
 * - 应对编排：被应对动作先出 → 30% 应对动作插入 → 被应对慢放 → 两者播完；
 *   三种应对（防御应对攻击 / 攻击应对状态 / 状态应对防御）都靠两侧动作区分，无金环。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildMotionPlan,
  hitTierOf,
  type MotionTiming,
} from '../src/components/battle/motion/battleMotionPlan.ts';
import { spriteAnimationOf } from '../src/components/battle/motion/battleMotionCss.ts';
import { motionTimingOf } from '../src/components/battle/motion/motionTiming.ts';
import { hpTrailTarget } from '../src/components/battle/motion/useHpTrail.ts';
import { parseEventsJson } from '../src/components/battle/wireEvent.ts';
import { buildSideOfPet } from '../src/components/battle/motion/battleSideOfPet.ts';

/** 用户设置 normal=600ms/条；Web 横幅第 0 行在 step 后出现。 */
const timing: MotionTiming = {
  stepMs: 600,
  firstRowAtMs: 600,
  impactDelayMs: 117, // lunge 260 × 0.45
  actionDurationMs: {
    idle: 0,
    'attack-lunge': 260,
    'status-cast': 360,
    'guard-brace': 300,
    'resonance-cast': 620,
    'hit-shake': 320,
    'faint-collapse': 720,
    'revive-rise': 520,
    'swap-in': 560,
  },
  floatDurationMs: 900,
  shakeDurationMs: 320,
  flashDurationMs: 180,
};

/** 两位精灵：p1_0 我方、p2_0 敌方。 */
const sideOfPet = (id: string): 'my' | 'opp' | null => {
  if (id === 'p1_0') return 'my';
  if (id === 'p2_0') return 'opp';
  return null;
};

test('无事件 ⇒ 空计划', () => {
  const plan = buildMotionPlan({ events: [], sideOfPet, timing });
  assert.equal(plan.empty, true);
  assert.deepEqual(plan.units, []);
  assert.deepEqual(plan.floats, []);
  assert.equal(plan.endMs, 0);
});

test('伤害事件 ⇒ 攻方前冲 + 受方震动/闪白/浮字（命中点延迟）', () => {
  const plan = buildMotionPlan({
    events: [{ kind: 'damage', payload: { attacker_id: 'p1_0', defender_id: 'p2_0', damage: 128 } }],
    sideOfPet,
    timing,
  });
  assert.equal(plan.empty, false);
  assert.deepEqual(plan.units.map((u) => [u.side, u.action]), [
    ['my', 'attack-lunge'],
    ['opp', 'hit-shake'],
  ]);
  const hit = plan.units.find((u) => u.action === 'hit-shake');
  assert.equal(hit?.delayMs, 117, '受击在攻击命中点出现，而不是与出手同刻');
  assert.deepEqual(plan.floats.map((f) => [f.side, f.text]), [['opp', '-128']]);
  assert.equal(plan.floats[0].delayMs, 117);
  assert.equal(plan.flashes.length, 1);
  assert.equal(plan.flashes[0].delayMs, 117);
  assert.equal(plan.shakes[0].power, 'light', '无 derivation ⇒ normal ⇒ 轻震');
});

test('状态/防御技能 ⇒ 各自独立动作（不再一律前冲）', () => {
  const status = buildMotionPlan({
    events: [
      { kind: 'skill_used', payload: { pet_id: 'p1_0', skill_name: '聚能', category: 'status' } },
    ],
    sideOfPet,
    timing,
  });
  assert.deepEqual(status.units.map((u) => [u.side, u.action]), [['my', 'status-cast']]);

  const defense = buildMotionPlan({
    events: [
      { kind: 'skill_used', payload: { pet_id: 'p2_0', skill_name: '冰墙', category: 'defense' } },
    ],
    sideOfPet,
    timing,
  });
  assert.deepEqual(defense.units.map((u) => [u.side, u.action]), [['opp', 'guard-brace']]);
});

test('共鸣魔法 ⇒ resonance-cast（固定单色，不读三型）', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'resonance', payload: { player_id: 'p1', resonance_type: 'evolution_power' } },
    ],
    sideOfPet: (id, playerId) => (playerId === 'p1' ? 'my' : playerId === 'p2' ? 'opp' : null),
    timing,
  });
  assert.deepEqual(plan.units.map((u) => [u.side, u.action]), [['my', 'resonance-cast']]);
});

test('阵亡/复活 ⇒ 抖动缩小淡出 / 升起', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'faint', payload: { pet_id: 'p2_0' } },
      { kind: 'revive', payload: { pet_id: 'p1_0', hp_after: 120 } },
    ],
    sideOfPet,
    timing,
  });
  assert.deepEqual(
    plan.units.map((u) => u.action),
    ['faint-collapse', 'revive-rise'],
  );
});

test('换人 ⇒ 单条 swap-in（两段动作在 keyframes 内完成）', () => {
  const plan = buildMotionPlan({
    events: [{ kind: 'switch', payload: { player_id: 'p1', old_pet_id: 'p1_0', new_pet_id: 'p1_1' } }],
    sideOfPet: (id) => (id.startsWith('p1_') ? 'my' : id.startsWith('p2_') ? 'opp' : null),
    timing,
  });
  assert.deepEqual(
    plan.units.map((u) => [u.side, u.action, u.petId]),
    [['my', 'swap-in', 'p1_1']],
  );
});

test('克制/应对成功 ⇒ 重震（量级本身是信息）', () => {
  const superHit = buildMotionPlan({
    events: [
      {
        kind: 'damage',
        payload: { attacker_id: 'p1_0', defender_id: 'p2_0', damage: 300, derivation: { inputs: { typeModifier: 2 } } },
      },
    ],
    sideOfPet,
    timing,
  });
  assert.equal(superHit.shakes[0].power, 'heavy');
  assert.equal(superHit.flashes[0].tier, 'super');

  const counter = buildMotionPlan({
    events: [{ kind: 'damage', payload: { attacker_id: 'p1_0', defender_id: 'p2_0', damage: 90, is_counter_success: true } }],
    sideOfPet,
    timing,
  });
  assert.equal(counter.shakes[0].power, 'heavy');
  assert.equal(counter.flashes[0].tier, 'counter');
});

test('reducedMotion ⇒ 位移/震屏/闪白全消失，浮字保留', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'skill_used', payload: { pet_id: 'p1_0', category: 'status' } },
      { kind: 'damage', payload: { attacker_id: 'p1_0', defender_id: 'p2_0', damage: 128 } },
      { kind: 'faint', payload: { pet_id: 'p2_0' } },
    ],
    sideOfPet,
    timing,
    reducedMotion: true,
  });
  assert.deepEqual(plan.units, [], '降级后不应有位移动作');
  assert.deepEqual(plan.shakes, [], '降级后不应震屏');
  assert.deepEqual(plan.flashes, [], '降级后不应闪白');
  assert.deepEqual(plan.floats.map((f) => f.text), ['-128'], '浮字是读数，必须保留');
});

test('侧别无法判定 ⇒ 不产出动作（不猜）', () => {
  const plan = buildMotionPlan({
    events: [{ kind: 'damage', payload: { attacker_id: 'unknown_a', defender_id: 'unknown_b', damage: 50 } }],
    sideOfPet: () => null,
    timing,
  });
  assert.equal(plan.empty, true);
});

test('hitTierOf 只认事件里已有的依据（不前端补算克制）', () => {
  assert.equal(hitTierOf({}), 'normal');
  assert.equal(hitTierOf({ derivation: { inputs: { typeModifier: 0.5 } } }), 'resist');
  assert.equal(hitTierOf({ derivation: { inputs: { typeModifier: 1 } } }), 'normal');
  assert.equal(hitTierOf({ is_counter_success: true, derivation: { inputs: { typeModifier: 2 } } }), 'counter');
});

test('同侧多条浮字递增错峰序号', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'status_tick', payload: { pet_id: 'p2_0', damage: 12 } },
      { kind: 'damage', payload: { attacker_id: 'p1_0', defender_id: 'p2_0', damage: 30 } },
    ],
    sideOfPet,
    timing,
  });
  assert.deepEqual(plan.floats.map((f) => f.index), [0, 1]);
});

// ── 拍（beat）：与战报横幅对齐 ─────────────────────────────────────────────

test('拍携带横幅行号与 atMs：phase_start 不占行', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'phase_start', payload: { phase_code: 'round_end' } },
      { kind: 'skill_used', payload: { pet_id: 'p1_0', player_id: 'p1', category: 'status' } },
      { kind: 'damage', payload: { attacker_id: 'p1_0', defender_id: 'p2_0', damage: 128 } },
    ],
    sideOfPet,
    timing,
  });
  assert.equal(plan.rowCount, 2);
  // 出手拍 = 横幅第 1 行（row 0，atMs=step）；伤害拍 = 横幅第 2 行（row 1）。
  assert.deepEqual(
    plan.beats.map((b) => [b.row, b.atMs, b.units[0]?.action]),
    [
      [0, 600, 'status-cast'],
      [1, 1200, 'attack-lunge'],
    ],
  );
  assert.deepEqual(plan.beats[1].floats.map((f) => f.text), ['-128']);
  assert.equal(plan.beats[1].flashes.length, 1);
  assert.equal(plan.beats[1].shakes.length, 1);
});

test('reducedMotion ⇒ 拍仍在（floats-only 拍），浮字按时刻可播', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'skill_used', payload: { pet_id: 'p1_0', category: 'status' } },
      { kind: 'damage', payload: { attacker_id: 'p1_0', defender_id: 'p2_0', damage: 128 } },
    ],
    sideOfPet,
    timing,
    reducedMotion: true,
  });
  assert.equal(plan.empty, false);
  assert.deepEqual(plan.units, []);
  assert.equal(plan.beats.length, 1, '伤害拍只剩浮字，但拍本身必须在');
  assert.deepEqual(plan.beats[0].floats.map((f) => f.text), ['-128']);
  assert.equal(plan.beats[0].atMs, 1200);
});

test('扁平事件（无 payload 壳）⇒ 计划照常产出（本地引擎链路形状）', () => {
  const plan = buildMotionPlan({
    events: [{ kind: 'damage', attacker_id: 'p1_0', defender_id: 'p2_0', damage: 88 } as unknown as { kind: string }],
    sideOfPet,
    timing,
  });
  assert.equal(plan.empty, false);
  assert.deepEqual(plan.units.map((u) => [u.side, u.action]), [
    ['my', 'attack-lunge'],
    ['opp', 'hit-shake'],
  ]);
  assert.deepEqual(plan.floats.map((f) => f.text), ['-88']);
});

// ── 应对编排（ADR-373 用户 2026-11-20 口径） ────────────────────────────────

test('防御应对攻击：攻击先出，30% 处插防御，攻击慢放后两者播完', () => {
  const plan = buildMotionPlan({
    events: [
      // 引擎顺序：应对方先手 → 防御 skill_used 在攻击 damage 之前。
      { kind: 'skill_used', payload: { player_id: 'p1', pet_id: 'p1_0', category: 'defense', is_counter_success: true, countered_skill_category: 'physical' } },
      { kind: 'damage', payload: { attacker_id: 'p2_0', defender_id: 'p1_0', damage: 50 } },
    ],
    sideOfPet,
    timing,
  });
  // 场景挂到被应对攻击的拍上（row 1）；应对技能自己的 row 0 不再重复出动作。
  assert.equal(plan.beats.length, 1);
  assert.equal(plan.beats[0].row, 1);
  const attack = plan.units.find((u) => u.action === 'attack-lunge');
  const guard = plan.units.find((u) => u.action === 'guard-brace');
  assert.deepEqual([attack?.side, guard?.side], ['opp', 'my']);
  assert.equal(guard?.delayMs, 78, '防御在攻击演到 30%（260×0.3）时插入');
  assert.equal(attack?.slowAtMs, 78);
  assert.equal(attack?.slowFactor, 0.5);
  assert.equal(attack?.effectiveDurationMs, 442, '0.3d + 0.7d/0.5 = 1.7d');
  // 命中反馈落在慢放后的攻击峰值：0.3d + (0.45-0.3)d/0.5 = 156ms。
  assert.deepEqual(plan.floats.map((f) => [f.side, f.text, f.delayMs]), [['my', '-50', 156]]);
  assert.equal(plan.flashes[0].delayMs, 156);
  assert.equal(plan.shakes[0].delayMs, 156);
});

test('攻击应对状态：状态先出，30% 处插攻击，状态慢放', () => {
  const plan = buildMotionPlan({
    events: [
      // 引擎顺序：应对方（攻击）先手 → damage 在状态 skill_used 之前。
      { kind: 'damage', payload: { attacker_id: 'p1_0', defender_id: 'p2_0', damage: 90, is_counter_success: true, countered_skill_category: 'status' } },
      { kind: 'skill_used', payload: { player_id: 'p2', pet_id: 'p2_0', category: 'status' } },
    ],
    sideOfPet,
    timing,
  });
  assert.equal(plan.beats.length, 1);
  assert.equal(plan.beats[0].row, 1, '场景挂到被应对状态动作的拍上');
  const status = plan.units.find((u) => u.action === 'status-cast');
  const attack = plan.units.find((u) => u.action === 'attack-lunge');
  assert.deepEqual([status?.side, attack?.side], ['opp', 'my']);
  assert.equal(attack?.delayMs, 108, '状态 360 × 30%');
  assert.equal(status?.slowAtMs, 108);
  assert.equal(status?.effectiveDurationMs, 612, '0.3×360 + 0.7×360/0.5');
  // 应对攻击的命中反馈在攻击自身命中点：108 + 260×0.45 = 225ms。
  assert.deepEqual(plan.floats.map((f) => [f.side, f.text, f.delayMs]), [['opp', '-90', 225]]);
});

test('状态应对防御：防御先出，30% 处插状态，防御慢放', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'skill_used', payload: { player_id: 'p1', pet_id: 'p1_0', category: 'status', is_counter_success: true, countered_skill_category: 'defense' } },
      { kind: 'skill_used', payload: { player_id: 'p2', pet_id: 'p2_0', category: 'defense' } },
    ],
    sideOfPet,
    timing,
  });
  assert.equal(plan.beats.length, 1);
  assert.equal(plan.beats[0].row, 1);
  const guard = plan.units.find((u) => u.action === 'guard-brace');
  const status = plan.units.find((u) => u.action === 'status-cast');
  assert.deepEqual([guard?.side, status?.side], ['opp', 'my']);
  assert.equal(status?.delayMs, 90, '防御 300 × 30%');
  assert.equal(guard?.slowAtMs, 90);
  assert.equal(guard?.effectiveDurationMs, 510, '0.3×300 + 0.7×300/0.5');
  assert.deepEqual(plan.floats, [], '无伤害，不出浮字');
});

test('被应对技能被打断（无事件）：用 countered_skill_category 合成被应对动作', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'skill_used', payload: { player_id: 'p1', pet_id: 'p1_0', category: 'defense', is_counter_success: true, countered_skill_category: 'physical' } },
    ],
    sideOfPet,
    timing,
  });
  assert.equal(plan.beats.length, 1);
  assert.equal(plan.beats[0].row, 0, '无被应对事件 ⇒ 场景挂应对事件拍');
  assert.deepEqual(
    plan.units.map((u) => [u.side, u.action, u.delayMs ?? 0]),
    [
      ['opp', 'attack-lunge', 0],
      ['my', 'guard-brace', 78],
    ],
  );
  assert.equal(plan.units[0].slowAtMs, 78);
  assert.equal(plan.units[0].effectiveDurationMs, 442);
});

test('旧数据缺 countered_skill_category：用被应对事件反推类别', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'skill_used', payload: { player_id: 'p1', pet_id: 'p1_0', category: 'defense', is_counter_success: true } },
      { kind: 'damage', payload: { attacker_id: 'p2_0', defender_id: 'p1_0', damage: 50 } },
    ],
    sideOfPet,
    timing,
  });
  assert.equal(plan.beats.length, 1);
  assert.equal(plan.beats[0].row, 1, '从被应对的攻击事件反推并挂到它那一拍');
  assert.equal(plan.units.find((u) => u.action === 'guard-brace')?.delayMs, 78);
  assert.equal(plan.units.find((u) => u.action === 'attack-lunge')?.slowAtMs, 78);
});

test('应对场景 endMs 覆盖慢放后的动作与命中浮字（回放不截断）', () => {
  const plan = buildMotionPlan({
    events: [
      { kind: 'skill_used', payload: { player_id: 'p1', pet_id: 'p1_0', category: 'defense', is_counter_success: true, countered_skill_category: 'physical' } },
      { kind: 'damage', payload: { attacker_id: 'p2_0', defender_id: 'p1_0', damage: 50 } },
    ],
    sideOfPet,
    timing,
  });
  // row1 atMs=1200；慢放攻击 442ms；命中浮字 156+900=1056ms ⇒ endMs≥2256。
  assert.ok(plan.endMs >= 2256, `endMs=${plan.endMs} 应覆盖慢放动作与浮字`);
  assert.equal(plan.rowCount, 2);
});

// ── 真实链路回归锁：扁平 JSON 字符串 → parseEventsJson → buildMotionPlan ────────

test('真实链路：turnLog.events_json 扁平 JSON → 计划非空', () => {
  const eventsJson = JSON.stringify([
    { kind: 'phase_start', phase_code: 'before_move', phase_label: '出手前' },
    { kind: 'skill_used', player_id: 'p1', pet_id: '雷伊_0', skill_name: '瞬雷千斩', category: 'status' },
    { kind: 'damage', attacker_id: '雷伊_0', defender_id: '熔岩兽_0', skill_name: '瞬雷千斩', damage: 210, defender_hp_after: 120, hit_count: 1, is_counter_success: false },
  ]);
  const events = parseEventsJson(eventsJson);
  const sideOf = buildSideOfPet(
    [{ id: '101', name: '雷伊' }],
    [{ id: '201', name: '熔岩兽' }],
    { playerSides: { p1: 'my', p2: 'opp' } },
  );
  assert.ok(sideOf);
  const plan = buildMotionPlan({ events, sideOfPet: sideOf, timing });
  assert.equal(plan.empty, false, '扁平事件经真实解析器必须仍能产出动效（旧空壳缺陷回归锁）');
  assert.deepEqual(plan.beats.map((b) => [b.row, b.units.map((u) => u.side + ':' + u.action)]), [
    [0, ['my:status-cast']],
    [1, ['my:attack-lunge', 'opp:hit-shake']],
  ]);
  assert.deepEqual(plan.beats[1].floats.map((f) => [f.side, f.text]), [['opp', '-210']]);
});

// ── 动作映射：卡片形态与立绘舞台同源 ────────────────────────────────────────

test('spriteAnimationOf：9 动作全覆盖（方向随 facing），时长全取令牌', () => {
  assert.equal(spriteAnimationOf('attack-lunge', 'left')?.name, 'loyBattleLungeLeft');
  assert.equal(spriteAnimationOf('attack-lunge', 'right')?.name, 'loyBattleLungeRight');
  assert.equal(spriteAnimationOf('hit-shake', 'left')?.name, 'loyBattleHitShake');
  assert.equal(spriteAnimationOf('status-cast', 'left')?.name, 'loyBattleStatusCast');
  assert.equal(spriteAnimationOf('guard-brace', 'left')?.name, 'loyBattleGuardBraceLeft');
  assert.equal(spriteAnimationOf('guard-brace', 'right')?.name, 'loyBattleGuardBraceRight');
  assert.equal(spriteAnimationOf('resonance-cast', 'left')?.name, 'loyBattleResonanceCast');
  assert.equal(spriteAnimationOf('faint-collapse', 'left')?.name, 'loyBattleFaintCollapse');
  assert.equal(spriteAnimationOf('revive-rise', 'right')?.name, 'loyBattleReviveRise');
  assert.equal(spriteAnimationOf('swap-in', 'left')?.name, 'loyBattleSwapInLeft');
  assert.equal(spriteAnimationOf('swap-in', 'right')?.name, 'loyBattleSwapInRight');
  // 时长一律是令牌引用（CSS 变量字符串），不是裸毫秒。
  assert.match(spriteAnimationOf('attack-lunge', 'left')!.duration, /^var\(--loy-/);
  assert.match(spriteAnimationOf('faint-collapse', 'left')!.duration, /^var\(--loy-/);
  // idle / 未知 ⇒ 静止。
  assert.equal(spriteAnimationOf('idle', 'left'), null);
  assert.equal(spriteAnimationOf(undefined, 'left'), null);
});

// ── 回放倍速：2x 压缩动作时长（用户 2026-11-20 口径） ──────────────────────

test('motionTimingOf：2x 把动作/浮字/闪白/震屏时长全部压缩一半', () => {
  const fast = motionTimingOf(300, 2);
  assert.equal(fast.stepMs, 300, 'step 由调用方按速度除，timing 不再重复缩放');
  assert.equal(fast.actionDurationMs['attack-lunge'], 130);
  assert.equal(fast.actionDurationMs['faint-collapse'], 360);
  assert.equal(fast.floatDurationMs, 450);
  assert.equal(fast.shakeDurationMs, 160);
  assert.equal(fast.flashDurationMs, 90);
  assert.equal(fast.impactDelayMs, 59);

  const slow = motionTimingOf(1200, 0.5);
  assert.equal(slow.actionDurationMs['attack-lunge'], 520);
  assert.equal(slow.floatDurationMs, 1800);
  assert.equal(slow.flashDurationMs, 360);
});

// ── 残影分支：hpTrailTarget（HP 条旧值残影） ────────────────────────────────

test('hpTrailTarget：掉血停在旧值（等收回），回血/不变直接对齐', () => {
  assert.equal(hpTrailTarget(1.0, 0.6), 1.0, '掉血 ⇒ 残影先停在旧值');
  assert.equal(hpTrailTarget(0.4, 0.8), 0.8, '回血 ⇒ 残影直接对齐（不做反向拉长假动画）');
  assert.equal(hpTrailTarget(0.5, 0.5), 0.5, '不变 ⇒ 对齐');
});
