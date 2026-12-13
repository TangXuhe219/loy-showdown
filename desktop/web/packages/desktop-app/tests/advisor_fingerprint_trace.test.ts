/**
 * ADR-474 D8：决策点指纹差异留痕单测（纯函数 + 注入依赖，不依赖 wasm / Tauri）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFingerprintTrace,
  formatFingerprintDiffLine,
  readableFieldKey,
  readableFieldValue,
  type FingerprintTraceChange,
  type FingerprintTraceDiff,
  type FingerprintTraceField,
  type FingerprintTraceProjection,
} from '../src/lib/advisorFingerprintTrace.ts';

const field = (key: string, value: string): FingerprintTraceField => ({ key, value });

function makeTrace(opts: {
  projection: FingerprintTraceProjection | null;
  diff?: FingerprintTraceDiff | null;
}): {
  trace: ReturnType<typeof createFingerprintTrace>;
  lines: string[];
  diffCalls: Array<readonly FingerprintTraceField[]>;
  setProjection(next: FingerprintTraceProjection | null): void;
} {
  const lines: string[] = [];
  const diffCalls: Array<readonly FingerprintTraceField[]> = [];
  let projection = opts.projection;
  const trace = createFingerprintTrace({
    readProjection: () => projection,
    diffAgainst: (prevFields) => {
      diffCalls.push(prevFields);
      return opts.diff === undefined ? null : opts.diff;
    },
    log: (line) => lines.push(line),
  });
  return {
    trace,
    lines,
    diffCalls,
    setProjection(next) {
      projection = next;
    },
  };
}

test('指纹没变 ⇒ 不落行、changed:false；投影不可用 ⇒ 什么都不做', () => {
  const h = makeTrace({
    projection: { turn: 1, fingerprint: 'aaaa1111', fields: [field('s0.p0.hp', ',10/10')] },
  });
  const first = h.trace.sample('adopt');
  assert.equal(first.changed, true, '首次观测落一行');
  assert.equal(h.lines.length, 1);

  const second = h.trace.sample('mirror');
  assert.equal(second.changed, false);
  assert.equal(second.line, null);
  assert.equal(h.lines.length, 1, '指纹没变不落行');

  const h2 = makeTrace({ projection: null });
  const none = h2.trace.sample('mirror');
  assert.equal(none.changed, false);
  assert.equal(none.line, null);
  assert.equal(h2.lines.length, 0, '投影不可用不落行');
  assert.equal(h2.trace.last, null);
});

test('投影被门面收窄（droppedFields>0）⇒ 每个不同计数留一次痕，同计数不重复', () => {
  const h = makeTrace({
    projection: { turn: 1, fingerprint: 'aaaa1111', fields: [field('s0.p0.hp', ',10/10')], droppedFields: 2 },
  });
  h.trace.sample('adopt'); // 首次观测 + 收窄警告
  assert.equal(h.lines.filter((l) => l.includes('被门面丢弃')).length, 1, '收窄留一次痕');
  h.trace.sample('mirror'); // 指纹没变
  assert.equal(h.lines.filter((l) => l.includes('被门面丢弃')).length, 1, '同计数不重复');
  h.setProjection({ turn: 1, fingerprint: 'bbbb2222', fields: [field('s0.p0.hp', ',9/10')], droppedFields: 3 });
  h.trace.sample('mirror');
  assert.equal(h.lines.filter((l) => l.includes('被门面丢弃')).length, 2, '计数变了再留一次');
  assert.match(h.lines.find((l) => l.includes('3 项')) ?? '', /3 项/);
  // reset 后重新武装。
  h.trace.reset();
  h.trace.sample('adopt');
  assert.equal(h.lines.filter((l) => l.includes('被门面丢弃')).length, 3, 'reset 后同计数也会再报');
});

test('指纹变了且引擎给出差异 ⇒ 字段级行（键/读数可读化）', () => {
  const changes: FingerprintTraceChange[] = [
    { key: 's1.p0.hp', from: ',150/150', to: ',149/150' },
    { key: 's0.p1.energy', from: ',e7', to: ',e4' },
  ];
  const h = makeTrace({
    projection: { turn: 4, fingerprint: 'aaaaaaaa1111', fields: [field('s1.p0.hp', ',150/150')] },
    diff: { ok: true, changed: changes },
  });
  h.trace.sample('adopt'); // 首次观测
  h.setProjection({
    turn: 4,
    fingerprint: 'bbbbbbbb2222',
    fields: [field('s1.p0.hp', ',149/150')],
  });
  const sampled = h.trace.sample('adopt');
  assert.equal(sampled.changed, true);
  assert.equal(
    sampled.line,
    '[指纹·diff] turn=4 fp=aaaaaaaa→bbbbbbbb source=adopt 变更=敌.p1.hp 150/150→149/150；我.p2.energy 7→4',
  );
  assert.equal(h.lines.length, 2);
  assert.equal(h.diffCalls.length, 1, '只在指纹变的第二次采样求差异');
  assert.deepEqual(h.diffCalls[0], [field('s1.p0.hp', ',150/150')]);
});

test('引擎差异不可用时如实留痕（导出缺席 / 引擎报错两种）', () => {
  const h = makeTrace({
    projection: { turn: 2, fingerprint: 'cccc3333', fields: [] },
    diff: null,
  });
  h.trace.sample('mirror');
  h.setProjection({ turn: 2, fingerprint: 'dddd4444', fields: [] });
  const unavailable = h.trace.sample('mirror');
  assert.match(String(unavailable.line), /差异不可用（引擎未提供差异导出）/);

  const h2 = makeTrace({
    projection: { turn: 2, fingerprint: 'cccc3333', fields: [] },
    diff: { ok: false, error: 'invalid_input' },
  });
  h2.trace.sample('mirror');
  h2.setProjection({ turn: 2, fingerprint: 'dddd4444', fields: [] });
  const bad = h2.trace.sample('mirror');
  assert.match(String(bad.line), /差异不可用（invalid_input）/);
});

test('键新增 / 消失（from 或 to 为 null）⇒ 读数显示 ∅', () => {
  const line = formatFingerprintDiffLine({
    turn: 3,
    prevFingerprint: 'aaaaaaaa',
    fingerprint: 'bbbbbbbb',
    source: 'mirror',
    changes: [
      { key: 's0.p0.pet', from: null, to: '|p0:水灵#f1' },
      { key: 's1.p2.lives', from: ',l3', to: null },
    ],
  });
  assert.match(line, /我\.p1\.pet ∅→水灵#f1/);
  assert.match(line, /敌\.p3\.lives 3→∅/);
});

test('超过 40 项差异 ⇒ 折叠成「…另 N 项」', () => {
  const changes: FingerprintTraceChange[] = Array.from({ length: 45 }, (_, i) => ({
    key: `s0.p0.cd.s${i}`,
    from: `,c${i}=1`,
    to: `,c${i}=2`,
  }));
  const line = formatFingerprintDiffLine({
    turn: 9,
    prevFingerprint: 'aaaaaaaa',
    fingerprint: 'bbbbbbbb',
    source: 'adopt',
    changes,
  });
  assert.match(line, /…另 5 项/);
  assert.equal(line.split('；').length, 41, '40 项 + 折叠段');
});

test('首次观测 / reset 后再采样又是首次观测', () => {
  const h = makeTrace({
    projection: { turn: 1, fingerprint: 'eeee5555', fields: [] },
  });
  const first = h.trace.sample('adopt');
  assert.match(String(first.line), /首次观测（无上一份投影）/);
  assert.equal(h.diffCalls.length, 0, '首次观测不等差异');

  h.trace.reset();
  assert.equal(h.trace.last, null);
  const again = h.trace.sample('mirror');
  assert.match(String(again.line), /首次观测（无上一份投影）/);
  assert.match(String(again.line), /source=mirror/);
});

test('readableFieldKey：三侧映射 + 认不出的键原样', () => {
  assert.equal(readableFieldKey('s0.p1.hp'), '我.p2.hp');
  assert.equal(readableFieldKey('s1.current_idx'), '敌.current_idx');
  assert.equal(readableFieldKey('turn_phase'), 'turn_phase');
});

test('readableFieldValue：七类键的读数与分隔符剥离', () => {
  assert.equal(readableFieldValue('s0.p0.hp', ',61/150'), '61/150');
  assert.equal(readableFieldValue('s0.p0.energy', ',e3'), '3');
  assert.equal(readableFieldValue('s0.p0.fainted', ',f1'), '亡');
  assert.equal(readableFieldValue('s0.p0.fainted', ',f0'), '活');
  assert.equal(readableFieldValue('s1.current_idx', '|s0:i1'), '1');
  assert.equal(readableFieldValue('s1.p0.lives', ',l3'), '3');
  assert.equal(readableFieldValue('s0.p0.pet', '|p0:名#id'), '名#id');
  assert.equal(readableFieldValue('s0.p0.cd.s1', ',c3=2'), '2');
  assert.equal(readableFieldValue('s0.p0.hp', null), '∅');
});
