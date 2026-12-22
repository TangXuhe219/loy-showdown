/**
 * ADR-460 D1：决策点纯函数 + 去抖 tracker 单测（手写假定时器，不依赖真实时钟）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDecisionPointTracker,
  decisionPointCoordinatesMismatch,
  formatDecisionPointEvent,
  formatDecisionPointLife,
  reduceDecisionPoint,
  sameDecisionPointIdentity,
  shouldComputeAdvice,
  type AdviceAvailability,
  type DecisionPointIdentity,
  type DecisionPointState,
  type DecisionPointVerdict,
} from '../src/lib/advisorDecisionPoint.ts';

const id = (turn: number | null, fingerprint: string | null): DecisionPointIdentity => ({
  turn,
  fingerprint,
});

/** issue #187：状态的修订层两字段（revision / volatileFingerprint）缺省形态。 */
const st = (
  identity: DecisionPointIdentity,
  availability: AdviceAvailability,
  openedAtMs: number,
  revision = 0,
  volatileFingerprint: string | null = null,
): DecisionPointState => ({ identity, availability, openedAtMs, revision, volatileFingerprint });

test('reduceDecisionPoint：null ⇒ opened（openedAtMs=nowMs）', () => {
  const v = reduceDecisionPoint(null, { identity: id(1, 'fp1'), availability: 'ok', volatileFingerprint: 'vf0' }, 100);
  assert.equal(v.kind, 'opened');
  if (v.kind !== 'opened') return;
  assert.deepEqual(v.state, st(id(1, 'fp1'), 'ok', 100, 0, 'vf0'));
});

test('reduceDecisionPoint：同身份（含修订层同）⇒ unchanged 且原状态引用不变', () => {
  const prev = st(id(1, 'fp1'), 'ok', 100, 2, 'vf2');
  const v = reduceDecisionPoint(prev, { identity: id(1, 'fp1'), availability: 'ok', volatileFingerprint: 'vf2' }, 999);
  assert.equal(v.kind, 'unchanged');
  if (v.kind !== 'unchanged') return;
  assert.equal(v.state, prev);
});

test('reduceDecisionPoint：身份变 ⇒ superseded（from=旧身份，openedAtMs 更新、revision 归零）', () => {
  const prev = st(id(1, 'fp1'), 'ok', 100, 3, 'vf3');
  const v = reduceDecisionPoint(prev, { identity: id(2, 'fp2'), availability: 'ok', volatileFingerprint: 'vf4' }, 250);
  assert.equal(v.kind, 'superseded');
  if (v.kind !== 'superseded') return;
  assert.deepEqual(v.from, id(1, 'fp1'));
  assert.deepEqual(v.state, st(id(2, 'fp2'), 'ok', 250, 0, 'vf4'));
});

test('reduceDecisionPoint：同身份可用性变 ⇒ availability 且 openedAtMs/revision 不变', () => {
  const prev = st(id(3, 'abc'), 'ok', 42, 1, 'vf1');
  const v = reduceDecisionPoint(prev, { identity: id(3, 'abc'), availability: 'skill_sync', volatileFingerprint: 'vf1' }, 777);
  assert.equal(v.kind, 'availability');
  if (v.kind !== 'availability') return;
  assert.equal(v.from, 'ok');
  assert.equal(v.to, 'skill_sync');
  assert.equal(v.state.openedAtMs, 42);
  assert.equal(v.state.revision, 1, '可用性迁移不重置修订号');
  assert.equal(v.state.availability, 'skill_sync');
});

// ── issue #187 / ADR-474 §6.2：修订层（revised）判定 ─────────────────────────

test('reduceDecisionPoint：身份同 + 全指纹变 ⇒ revised（revision+1、身份/openedAtMs 不变）', () => {
  const prev = st(id(5, 'identA'), 'ok', 100, 1, 'full1');
  const v = reduceDecisionPoint(prev, { identity: id(5, 'identA'), availability: 'ok', volatileFingerprint: 'full2' }, 999);
  assert.equal(v.kind, 'revised');
  if (v.kind !== 'revised') return;
  assert.equal(v.from, 'full1', 'from = 旧全指纹');
  assert.deepEqual(v.state.identity, id(5, 'identA'), '身份层不变');
  assert.equal(v.state.openedAtMs, 100, '决策点没换，开启时刻不动');
  assert.equal(v.state.revision, 2, '修订号递增');
  assert.equal(v.state.volatileFingerprint, 'full2');
});

test('reduceDecisionPoint：可用性变化优先于修订判定（availability 先判）', () => {
  const prev = st(id(5, 'identA'), 'ok', 100, 0, 'full1');
  const v = reduceDecisionPoint(prev, { identity: id(5, 'identA'), availability: 'misalign', volatileFingerprint: 'full2' }, 200);
  assert.equal(v.kind, 'availability', '可用性与修订同时变化 ⇒ availability（既有优先级保持）');
  if (v.kind === 'availability') assert.equal(v.state.revision, 0, '不借道修订分支');
});

test('reduceDecisionPoint：volatileFingerprint null 与字符串互变也算修订（null≠值）', () => {
  const prev = st(id(5, 'identA'), 'ok', 100, 0, null);
  const v = reduceDecisionPoint(prev, { identity: id(5, 'identA'), availability: 'ok', volatileFingerprint: 'full1' }, 150);
  assert.equal(v.kind, 'revised');
  if (v.kind === 'revised') assert.equal(v.from, null);
});

test('reduceDecisionPoint：无身份（turn 与 fingerprint 皆 null）⇒ no_identity', () => {
  const prev = st(id(1, 'fp1'), 'ok', 1);
  assert.equal(reduceDecisionPoint(prev, { identity: id(null, null), availability: 'ok', volatileFingerprint: null }, 2).kind, 'no_identity');
  assert.equal(reduceDecisionPoint(null, { identity: id(null, null), availability: 'ok', volatileFingerprint: null }, 2).kind, 'no_identity');
});

test('shouldComputeAdvice 全分支', () => {
  const base = st(id(1, 'fp'), 'ok', 0, 1, 'vf');
  const ok: DecisionPointVerdict[] = [
    { kind: 'opened', state: base },
    { kind: 'superseded', state: base, from: id(0, 'old') },
    { kind: 'availability', state: base, from: 'skill_sync', to: 'ok' },
    { kind: 'revised', state: base, from: 'vfOld' },
  ];
  for (const v of ok) assert.equal(shouldComputeAdvice(v), true, `${v.kind} 可用 ⇒ 计算`);
  const no: DecisionPointVerdict[] = [
    { kind: 'opened', state: { ...base, availability: 'misalign' } },
    { kind: 'superseded', state: { ...base, availability: 'spectate' }, from: id(0, 'old') },
    { kind: 'availability', state: { ...base, availability: 'misalign' }, from: 'ok', to: 'misalign' },
    { kind: 'closed', state: base },
    { kind: 'unchanged', state: base },
    { kind: 'no_identity' },
  ];
  for (const v of no) assert.equal(shouldComputeAdvice(v), false, `${v.kind} ⇒ 不计算`);
});

test('sameDecisionPointIdentity：null/undefined 与无身份等价', () => {
  assert.equal(sameDecisionPointIdentity(null, undefined), true);
  assert.equal(sameDecisionPointIdentity(id(null, null), null), true);
  assert.equal(sameDecisionPointIdentity(id(1, 'a'), id(1, 'a')), true);
  assert.equal(sameDecisionPointIdentity(id(1, 'a'), id(1, 'b')), false);
  assert.equal(sameDecisionPointIdentity(id(1, 'a'), id(2, 'a')), false);
});

interface Harness {
  tracker: ReturnType<typeof createDecisionPointTracker>;
  events: Array<{ kind: string; verdict: DecisionPointVerdict; source: string }>;
  setIdentity(next: DecisionPointIdentity): void;
  setAvailability(next: AdviceAvailability): void;
  setVolatileFingerprint(next: string | null): void;
  setNow(next: number): void;
  runTimers(): void;
  timerCount(): number;
  computeCount(): number;
}

function makeHarness(): Harness {
  let now = 0;
  let nextTimerId = 1;
  let timers: Array<{ id: number; fn: () => void }> = [];
  let identity: DecisionPointIdentity = id(1, 'fp1');
  let availability: AdviceAvailability = 'ok';
  let volatileFp: string | null = null;
  const events: Harness['events'] = [];
  const tracker = createDecisionPointTracker({
    debounceMs: 150,
    setTimer(fn) {
      const timerId = nextTimerId++;
      timers.push({ id: timerId, fn });
      return timerId;
    },
    clearTimer(handle) {
      timers = timers.filter((t) => t.id !== handle);
    },
    nowMs: () => now,
    readIdentity: () => identity,
    readVolatileFingerprint: () => volatileFp,
    readAvailability: () => availability,
    onEvent: (verdict, source) => {
      events.push({ kind: verdict.kind, verdict, source });
    },
  });
  return {
    tracker,
    events,
    setIdentity(next) {
      identity = next;
    },
    setAvailability(next) {
      availability = next;
    },
    setVolatileFingerprint(next) {
      volatileFp = next;
    },
    setNow(next) {
      now = next;
    },
    runTimers() {
      const due = timers;
      timers = [];
      for (const t of due) t.fn();
    },
    timerCount: () => timers.length,
    computeCount: () => events.filter((e) => shouldComputeAdvice(e.verdict)).length,
  };
}

test('tracker：开启 fp1(ok) → 技能面停发 → 同 fp1 恢复 ⇒ 计算恰 2 次', () => {
  const h = makeHarness();
  h.tracker.notify('mirror');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened']);
  assert.equal(h.computeCount(), 1);

  h.setAvailability('skill_sync');
  h.tracker.notify('availability');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened', 'availability']);
  const stop = h.events[1].verdict;
  assert.equal(stop.kind, 'availability');
  if (stop.kind === 'availability') {
    assert.equal(stop.from, 'ok');
    assert.equal(stop.to, 'skill_sync');
  }
  assert.equal(h.computeCount(), 1);

  h.setAvailability('ok');
  h.tracker.notify('availability');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened', 'availability', 'availability']);
  const resume = h.events[2].verdict;
  assert.equal(resume.kind, 'availability');
  if (resume.kind === 'availability') {
    assert.equal(resume.from, 'skill_sync');
    assert.equal(resume.to, 'ok');
  }
  assert.equal(h.computeCount(), 2);
});

test('tracker：去抖窗口内身份连续变化三次 ⇒ 只评估 1 次、计算 1 次（读到最后的身份）', () => {
  const h = makeHarness();
  h.setIdentity(id(1, 'fp1'));
  h.tracker.notify('mirror');
  h.setIdentity(id(2, 'fp2'));
  h.tracker.notify('adopt');
  h.setIdentity(id(3, 'fp3'));
  h.tracker.notify('mirror');
  assert.equal(h.timerCount(), 1);
  h.runTimers();
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].kind, 'opened');
  const v = h.events[0].verdict;
  assert.equal(v.kind, 'opened');
  if (v.kind === 'opened') assert.deepEqual(v.state.identity, id(3, 'fp3'));
  assert.equal(h.computeCount(), 1);
});

test('tracker：去抖窗口内三次 notify 但身份与可用性都没变 ⇒ 1 次评估、0 事件、0 计算', () => {
  const h = makeHarness();
  h.setIdentity(id(1, 'fp1'));
  h.tracker.notify('mirror');
  h.runTimers(); // 先开启
  assert.equal(h.events.length, 1);

  h.tracker.notify('mirror');
  h.tracker.notify('adopt');
  h.tracker.notify('availability');
  assert.equal(h.timerCount(), 1);
  h.runTimers();
  assert.equal(h.events.length, 1, 'unchanged 不产生事件');
  assert.equal(h.computeCount(), 1);
});

test('tracker：reset 有状态 ⇒ 恰 1 次 closed；再 reset 不回调；reset 后首个有效观测 ⇒ opened', () => {
  const h = makeHarness();
  h.tracker.notify('mirror');
  h.runTimers();
  assert.equal(h.events.length, 1);

  h.tracker.reset();
  h.tracker.reset();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened', 'closed']);
  assert.equal(h.tracker.state, null);

  h.tracker.notify('mirror');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened', 'closed', 'opened']);
});

test('tracker：待决定时器存在时 reset ⇒ 定时器被取消、不再评估', () => {
  const h = makeHarness();
  h.tracker.notify('mirror');
  assert.equal(h.tracker.pending, true);
  h.tracker.reset();
  assert.equal(h.tracker.pending, false);
  assert.equal(h.timerCount(), 0);
  h.runTimers();
  assert.equal(h.events.length, 0);
});

test('tracker：开启时可用性不是 ok ⇒ 不计算；之后恢复 ok ⇒ 计算 1 次', () => {
  const h = makeHarness();
  h.setAvailability('misalign');
  h.tracker.notify('mirror');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened']);
  assert.equal(h.computeCount(), 0);

  h.setAvailability('ok');
  h.tracker.notify('availability');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened', 'availability']);
  assert.equal(h.computeCount(), 1);
});

test('tracker：观战 ok → spectate 不计算；spectate → ok 计算且身份不变', () => {
  const h = makeHarness();
  h.tracker.notify('mirror');
  h.runTimers();
  assert.equal(h.computeCount(), 1);

  h.setAvailability('spectate');
  h.tracker.notify('availability');
  h.runTimers();
  assert.equal(h.computeCount(), 1, '进入观战不计算');

  h.setAvailability('ok');
  h.tracker.notify('availability');
  h.runTimers();
  assert.equal(h.computeCount(), 2, '观战恢复计算');
  const last = h.events[h.events.length - 1].verdict;
  assert.equal(last.kind, 'availability');
  if (last.kind === 'availability') assert.equal(last.state.openedAtMs, 0, '身份未变 ⇒ openedAtMs 不变');
  const state = h.tracker.state;
  assert.deepEqual(state?.identity, id(1, 'fp1'));
});

test('tracker：新身份的 openedAtMs = 去抖窗口内首次 notify 的时刻（不是评估时刻）', () => {
  const h = makeHarness();
  h.setNow(1000);
  h.tracker.notify('mirror');
  h.setNow(1150);
  h.runTimers(); // 去抖 150ms 后才评估
  const v = h.events[0].verdict;
  assert.equal(v.kind, 'opened');
  if (v.kind === 'opened') assert.equal(v.state.openedAtMs, 1000, '开启时刻 = 状态写入时刻，去抖窗口计入延迟');

  h.setNow(3000);
  h.setIdentity(id(2, 'fp2'));
  h.tracker.notify('adopt');
  h.setNow(3150);
  h.runTimers();
  const s = h.events[1].verdict;
  assert.equal(s.kind, 'superseded');
  if (s.kind === 'superseded') assert.equal(s.state.openedAtMs, 3000);
});

test('formatDecisionPointEvent：字段形态（null ⇒ -，superseded 带旧身份，revised 带 rev/vfp）', () => {
  const state = st(id(3, 'abc'), 'ok', 0, 1, 'full9');
  assert.equal(
    formatDecisionPointEvent({ kind: 'opened', state }, 'mirror'),
    'event=opened turn=3 fp=abc avail=ok from=- source=mirror',
  );
  assert.equal(
    formatDecisionPointEvent({ kind: 'superseded', state, from: id(2, 'prev') }, 'adopt'),
    'event=superseded turn=3 fp=abc avail=ok from=2/prev source=adopt',
  );
  assert.equal(
    formatDecisionPointEvent(
      { kind: 'availability', state: { ...state, availability: 'misalign' }, from: 'ok', to: 'misalign' },
      'availability',
    ),
    'event=availability turn=3 fp=abc avail=misalign from=ok source=availability',
  );
  assert.equal(
    formatDecisionPointEvent(
      { kind: 'superseded', state: { identity: id(null, null), availability: 'ok', openedAtMs: 0 }, from: id(null, 'old') },
      'mirror',
    ),
    'event=superseded turn=- fp=- avail=ok from=-/old source=mirror',
  );
  assert.equal(
    formatDecisionPointEvent({ kind: 'no_identity' }, 'session'),
    'event=no_identity turn=- fp=- avail=- from=- source=session',
  );
  assert.equal(
    formatDecisionPointEvent({ kind: 'revised', state, from: 'fullOld1' }, 'adopt'),
    'event=revised turn=3 fp=abc avail=ok rev=1 vfp=full9 from=fullOld1 source=adopt',
  );
});

// ── ADR-474 D8：结束事件带出旧状态 + 寿命摘要（追加，不改既有用例） ──────────────

interface EndedHarness {
  tracker: ReturnType<typeof createDecisionPointTracker>;
  events: Array<{ kind: string; ended: DecisionPointState | null }>;
  setIdentity(next: DecisionPointIdentity): void;
  setAvailability(next: AdviceAvailability): void;
  setNow(next: number): void;
}

function makeEndedHarness(): EndedHarness {
  let now = 0;
  let identity: DecisionPointIdentity = id(1, 'fp1');
  let availability: AdviceAvailability = 'ok';
  let volatileFp: string | null = null;
  const events: EndedHarness['events'] = [];
  const tracker = createDecisionPointTracker({
    debounceMs: 150,
    setTimer: () => 1,
    clearTimer: () => {},
    nowMs: () => now,
    readIdentity: () => identity,
    readVolatileFingerprint: () => volatileFp,
    readAvailability: () => availability,
    onEvent: (verdict, _source, ended) => {
      events.push({ kind: verdict.kind, ended });
    },
  });
  return {
    tracker,
    events,
    setIdentity(next) {
      identity = next;
    },
    setAvailability(next) {
      availability = next;
    },
    setNow(next) {
      now = next;
    },
  };
}

test('事件第三参 ended：superseded ⇒ 旧状态；opened / availability ⇒ null；reset 的 closed ⇒ 被关闭状态', () => {
  const h = makeEndedHarness();
  h.setNow(1000);
  h.tracker.notify('mirror');
  h.tracker.flush();
  assert.equal(h.events[0].kind, 'opened');
  assert.equal(h.events[0].ended, null, 'opened 无旧状态');

  h.setNow(1700);
  h.setIdentity(id(2, 'fp2'));
  h.tracker.notify('adopt');
  h.tracker.flush();
  assert.equal(h.events[1].kind, 'superseded');
  assert.deepEqual(h.events[1].ended?.identity, id(1, 'fp1'), '带出被取代的旧身份');
  assert.equal(h.events[1].ended?.openedAtMs, 1000, '旧状态的开启时刻（不是新点的）');

  h.setNow(2000);
  h.setAvailability('skill_sync');
  h.tracker.notify('availability');
  h.tracker.flush();
  assert.equal(h.events[2].kind, 'availability');
  assert.equal(h.events[2].ended, null, 'availability 决策点未换');

  h.setNow(2500);
  h.tracker.reset();
  assert.equal(h.events[3].kind, 'closed');
  assert.deepEqual(h.events[3].ended?.identity, id(2, 'fp2'), '带出被关闭的状态');
  assert.equal(h.events[3].ended?.openedAtMs, 1700);
});

test('formatDecisionPointLife：指纹前 8 位 / 回合 / 开启时刻 / 存活毫秒 / 期间模拟数', () => {
  const ended = st(id(3, 'abcdef123456'), 'ok', 1000);
  assert.equal(
    formatDecisionPointLife(ended, 1750, null),
    'fp=abcdef12 turn=3 openAtMs=1000 livedMs=750 sims=-',
  );
  assert.equal(
    formatDecisionPointLife(ended, 999, 12),
    'fp=abcdef12 turn=3 openAtMs=1000 livedMs=0 sims=12',
    '时钟回拨不得产出负寿命',
  );
  assert.equal(
    formatDecisionPointLife(st(id(null, null), 'misalign', 5), 6, 0),
    'fp=- turn=- openAtMs=5 livedMs=1 sims=0',
  );
});

// ── issue #187：tracker 集成——修订层只递增修订号，不换决策点 ──────────────────

test('tracker：身份不变、全指纹连续变 ⇒ opened → revised → revised（revision 递增、不 superseded）', () => {
  const h = makeHarness();
  h.setVolatileFingerprint('vf0');
  h.tracker.notify('mirror');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened']);
  assert.equal(h.tracker.state?.revision, 0);

  h.setVolatileFingerprint('vf1');
  h.tracker.notify('adopt');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened', 'revised']);
  assert.equal(h.tracker.state?.revision, 1, '第一次修订');
  assert.equal(h.tracker.state?.openedAtMs, h.events[0].verdict.state.openedAtMs, '决策点没换');
  assert.equal(h.computeCount(), 2, 'revised 也触发建议读数刷新');

  h.setVolatileFingerprint('vf2');
  h.tracker.notify('mirror');
  h.runTimers();
  assert.deepEqual(h.events.map((e) => e.kind), ['opened', 'revised', 'revised']);
  assert.equal(h.tracker.state?.revision, 2, '修订号持续递增');
  // 修订后身份层再变 ⇒ 仍是 superseded（修订层不吞身份层判定）。
  h.setIdentity(id(1, 'fp1-new'));
  h.tracker.notify('adopt');
  h.runTimers();
  assert.equal(h.events[3].kind, 'superseded');
  assert.equal(h.tracker.state?.revision, 0, '新决策点修订号归零');
});

test('decisionPointCoordinatesMismatch：旧回合输出在当前合法集必须判 mismatch', () => {
  // 同一回合、同一身份 ⇒ 不 mismatch
  assert.equal(
    decisionPointCoordinatesMismatch(id(3, 'fp3'), id(3, 'fp3')),
    false,
  );
  // turn 不一致（上一回合输出）
  assert.equal(
    decisionPointCoordinatesMismatch(id(2, 'fp2'), id(3, 'fp2')),
    true,
  );
  // 同 turn 但身份层换了（换宠/阵亡）
  assert.equal(
    decisionPointCoordinatesMismatch(id(3, 'fp3'), id(3, 'fp3b')),
    true,
  );
  // 当前坐标缺失（无会话）⇒ fail closed
  assert.equal(decisionPointCoordinatesMismatch(id(3, 'fp3'), null), true);
  // 预期无坐标（旧调用方）⇒ 不阻断
  assert.equal(decisionPointCoordinatesMismatch(id(null, null), id(3, 'fp3')), false);
});
