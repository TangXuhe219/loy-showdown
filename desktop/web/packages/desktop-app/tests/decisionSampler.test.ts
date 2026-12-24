/**
 * 批 1（ADR-353）· 实时决策采样器单测（node --test，裸环境可跑）。
 *
 * decisionSampler 顶层零 import（运行时依赖惰性解析），本测试经
 * `configureDecisionSamplerForTest` 注入 invoke / capture / 技能名表 / 结算映射，
 * 覆盖：
 *
 * | # | 场景 | 断言 |
 * |---|---|---|
 * | 1 | 技能指令（label 精确命中） | 样本落盘，slot = 引擎行的 slot，capturedAt=prev_tick |
 * | 2 | 换人指令（簇 → roster 名 → 换上·名） | slot 命中换人段 |
 * | 3 | 共鸣指令（action_id 命中） | slot = 60（resonance_only） |
 * | 4 | 明/暗变体不可解 | choice_variant_unresolvable，不落盘（不猜） |
 * | 5 | 技能不在候选面 | skill_not_in_face，不落盘 |
 * | 6 | 0x130b + 0x1322 成对到达 | 去重（dupDecision=1，只落一条） |
 * | 7 | 对手指令 / 同步空帧 | 不落盘（other_side / sync 计数） |
 * | 8 | 结算 | settle 行带 value（win=1）；去重表随会话清空 |
 * | 9 | 换人重名 | switch_name_ambiguous（不猜） |
 * | 10 | 无 wasm 快照 | no_capture 弃置（不伪造观测） |
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  configureDecisionSamplerForTest,
  decisionSamplerStats,
  decisionSamplerTick,
  onSettle,
  resetDecisionSamplerForTest,
  decisionSamplerSessionIdForTest,
  noteDecisionDivergence,
  recentDecisionDivergenceTurns,
  DECISION_SAMPLE_SCHEMA,
} from '../src/lib/decisionSampler.ts';

/** 造一拍 wasm 决策快照（形态 = battleCore.battleDecisionCapture 返回体）。 */
function makeCapture(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    turn: 3,
    state_fingerprint: 'fp-abc',
    encoder_version: 'v5-312-rust',
    features_base64: 'AAAA',
    features_dim: 312,
    candidates: [
      { action_id: 'use_skill:0', label: '相位移动', energy_cost: 2, note: null, is_forced_switch: false, affordable: true, slot: 0 },
      { action_id: 'use_skill:2:light', label: '齿轮切开（明）', energy_cost: 4, note: null, is_forced_switch: false, affordable: true, slot: 2 * 6 + 1 },
      { action_id: 'switch_pet:2', label: '换上·双光马', energy_cost: 0, note: null, is_forced_switch: false, affordable: true, slot: 48 + 2 * 2 },
      { action_id: 'resonance_only', label: '共鸣魔法', energy_cost: 0, note: null, is_forced_switch: false, affordable: true, slot: 60 },
    ],
    ...overrides,
  };
}

/** 指令环行。 */
function cmd(action: Record<string, unknown>, tWallUs = 1) {
  return { tWallUs, action };
}

/** 测试脚手架：注入传输，收集 append 行与 drain 队列（Rust drain 返回的是已解析对象）。 */
function rig(capture: () => Record<string, unknown> | null) {
  const appended: Record<string, unknown>[] = [];
  let drainQueue: unknown[] = [];
  let eventHandler: ((incoming: unknown) => void) | null = null;
  let eventConst = '';
  resetDecisionSamplerForTest();
  configureDecisionSamplerForTest({
    isTauriImpl: () => true,
    captureImpl: () => capture() as never,
    eventConstImpl: 'assistant://protocol-feed',
    eventListenImpl: (name, handler) => {
      eventConst = name;
      eventHandler = handler;
      return Promise.resolve(() => {});
    },
    invokeImpl: (c: string, args) => {
      if (c === 'assistant_protocol_decision_commands_drain') {
        const rows = drainQueue;
        drainQueue = [];
        return Promise.resolve(JSON.stringify({ rows, overflow: 0 }));
      }
      if (c === 'decision_sample_append') {
        appended.push(JSON.parse(String(args?.line)) as Record<string, unknown>);
        return Promise.resolve('{"ok":true}');
      }
      return Promise.reject(new Error(`意外命令：${c}`));
    },
    skillNameByIdImpl: new Map<number, string>([
      [7070290, '相位移动'],
      [7070160, '主轴'],
      [5550001, '齿轮切开'],
    ]),
    settleResultImpl: (code) =>
      code === 2 || code === 18 || code === 34 || code === 66 || code === 10 || code === 132 || code === 516
        ? 'win'
        : code === 4 || code === 68 || code === 12 || code === 260
          ? 'loss'
          : 'unknown',
  });
  return {
    appended,
    feed: (rows: unknown[]) => {
      drainQueue = rows;
    },
    eventName: () => eventConst,
    emit: (incoming: unknown) => {
      assert.ok(eventHandler, '协议事件监听应已安装');
      eventHandler(incoming);
    },
  };
}

/** 等 tick 的异步链跑完（decisionSamplerTick 内部 fire-and-forget）。 */
async function settleMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

test('技能指令：label 精确命中 → prev_tick 样本落盘', async () => {
  const r = rig(() => makeCapture());
  // 第一拍：建快照。
  decisionSamplerTick(907128850, ['机幕方舟', '蹦床松鼠', '双光马', '厉毒修萝']);
  await settleMicrotasks();
  // 第二拍：同 turn 指令到达。
  r.feed([cmd({ playerUin: 907128850, skillId: 7070290, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(907128850, ['机幕方舟', '蹦床松鼠', '双光马', '厉毒修萝']);
  await settleMicrotasks();

  const s = decisionSamplerStats();
  assert.equal(s.emitted, 1, '应产出 1 条样本');
  assert.equal(s.appended, 1, '应落盘 1 行');
  assert.equal(s.capturedAt.prev_tick, 1, '配对上一拍快照');
  const row = r.appended[0] as Record<string, any>;
  assert.equal(row.schema, DECISION_SAMPLE_SCHEMA);
  assert.equal(row.type, 'sample');
  assert.equal(row.turn, 3);
  assert.equal(row.chosen.slot, 0, 'use_skill:0 → slot 0');
  assert.equal(row.chosen.kind, 'use_skill');
  assert.equal(row.chosen.matchedBy, 'label_exact');
  assert.equal(row.chosenInLegal, true);
});

test('换人指令：簇 → roster 名 → 换上·名 命中', async () => {
  const roster = ['机幕方舟', '蹦床松鼠', '双光马', '厉毒修萝'];
  const r = rig(() => makeCapture());
  decisionSamplerTick(1, roster);
  await settleMicrotasks();
  r.feed([cmd({ playerUin: 1, special: '换人', changeInPetId: 3, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(1, roster);
  await settleMicrotasks();

  assert.equal(decisionSamplerStats().emitted, 1);
  const chosen = (r.appended[0] as Record<string, any>).chosen;
  assert.equal(chosen.slot, 52, 'switch_pet:2 → 48+4=52');
  assert.equal(chosen.kind, 'switch_pet');
});

test('共鸣指令：action_id 命中 resonance_only', async () => {
  const r = rig(() => makeCapture());
  decisionSamplerTick(1, []);
  await settleMicrotasks();
  r.feed([cmd({ playerUin: 1, special: '共鸣', syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(1, []);
  await settleMicrotasks();

  assert.equal(decisionSamplerStats().emitted, 1);
  assert.equal((r.appended[0] as Record<string, any>).chosen.slot, 60);
});

test('明/暗变体不可解 → choice_variant_unresolvable，不落盘', async () => {
  const r = rig(() => makeCapture());
  decisionSamplerTick(1, []);
  await settleMicrotasks();
  r.feed([cmd({ playerUin: 1, skillId: 5550001, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(1, []);
  await settleMicrotasks();

  const s = decisionSamplerStats();
  assert.equal(s.emitted, 0, '不落盘');
  assert.equal(s.dropped.choice_variant_unresolvable, 1);
});

test('技能不在候选面 → skill_not_in_face，不落盘', async () => {
  const r = rig(() => makeCapture());
  decisionSamplerTick(1, []);
  await settleMicrotasks();
  r.feed([cmd({ playerUin: 1, skillId: 7070160, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(1, []);
  await settleMicrotasks();

  const s = decisionSamplerStats();
  assert.equal(s.emitted, 0);
  assert.equal(s.dropped.skill_not_in_face, 1);
});

test('0x130b + 0x1322 成对 → 去重只留一条', async () => {
  const r = rig(() => makeCapture());
  decisionSamplerTick(7, []);
  await settleMicrotasks();
  r.feed([
    cmd({ playerUin: 7, skillId: 7070290, msgType: '0x130b', syncEmpty: false, incomplete: false }, 100),
    cmd({ playerUin: 7, skillId: 7070290, msgType: '0x1322', syncEmpty: false, incomplete: false }, 200),
  ]);
  decisionSamplerTick(7, []);
  await settleMicrotasks();

  const s = decisionSamplerStats();
  assert.equal(s.emitted, 1);
  assert.equal(s.dupDecision, 1, '第二条按同回合同动作去重');
});

test('对手指令 / 同步空帧不落盘', async () => {
  const r = rig(() => makeCapture());
  decisionSamplerTick(7, []);
  await settleMicrotasks();
  r.feed([
    cmd({ playerUin: 8, skillId: 7070290, syncEmpty: false, incomplete: false }),
    cmd({ playerUin: 7, skillId: null, special: null, syncEmpty: true, incomplete: false }),
  ]);
  decisionSamplerTick(7, []);
  await settleMicrotasks();

  const s = decisionSamplerStats();
  assert.equal(s.emitted, 0);
  assert.equal(s.cmdsOtherSide, 1);
  assert.equal(s.cmdsSyncOrBroken, 1);
});

test('结算行：win=1 落盘 + 会话去重表清空', async () => {
  const r = rig(() => makeCapture());
  decisionSamplerTick(7, []);
  await settleMicrotasks();
  r.feed([cmd({ playerUin: 7, skillId: 7070290, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(7, []);
  await settleMicrotasks();
  await onSettle(66); // WIN_HP

  const settleRow = r.appended.find((x) => (x as Record<string, any>).type === 'settle') as Record<string, any>;
  assert.ok(settleRow, '应有结算行');
  assert.equal(settleRow.value, 1);
  assert.equal(settleRow.result, 'win');
  // 结算后同 turn 同动作不再被旧去重表吞（新会话）。
  const before = decisionSamplerStats().emitted;
  r.feed([cmd({ playerUin: 7, skillId: 7070290, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(7, []);
  await settleMicrotasks();
  assert.equal(decisionSamplerStats().emitted, before + 1, '结算后去重表已清');
});

test('换人重名 → switch_name_ambiguous（不猜）', async () => {
  const roster = ['双光马', '双光马', '厉毒修萝'];
  const r = rig(() => makeCapture());
  decisionSamplerTick(1, roster);
  await settleMicrotasks();
  r.feed([cmd({ playerUin: 1, special: '换人', changeInPetId: 2, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(1, roster);
  await settleMicrotasks();

  const s = decisionSamplerStats();
  assert.equal(s.emitted, 0);
  assert.equal(s.dropped.switch_name_ambiguous, 1);
});

test('无 wasm 快照 → no_capture 弃置（不伪造观测）', async () => {
  const r = rig(() => null);
  r.feed([cmd({ playerUin: 1, skillId: 7070290, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(1, []);
  await settleMicrotasks();

  const s = decisionSamplerStats();
  assert.equal(s.emitted, 0);
  assert.equal(s.dropped.no_capture, 1);
});

test('Tauri 事件包装：battle_settle 触发结算行落盘（实机回归）', async () => {
  const r = rig(() => makeCapture());
  decisionSamplerTick(7, []);
  await settleMicrotasks();
  r.feed([cmd({ playerUin: 7, skillId: 7070290, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(7, []);
  await settleMicrotasks();

  const sample = r.appended.find((x) => (x as Record<string, any>).type === 'sample') as Record<string, any>;
  assert.ok(sample, '先落一条样本以建立会话');
  assert.equal(r.eventName(), 'assistant://protocol-feed');
  // 真实 Tauri listen 回调入参是 Event 包装（payload 在 .payload），不是裸载荷。
  r.emit({
    event: 'assistant://protocol-feed',
    id: 1,
    payload: { kind: 'battle_settle', settleJson: JSON.stringify({ resultCode: 66, rounds: 5 }) },
  });
  await settleMicrotasks();

  const settleRow = r.appended.find((x) => (x as Record<string, any>).type === 'settle') as Record<string, any>;
  assert.ok(settleRow, 'battle_settle 事件应落 settle 行');
  assert.equal(settleRow.result, 'win');
  assert.equal(settleRow.value, 1);
  assert.equal(settleRow.sessionId, sample.sessionId, '结算行按当前 sessions 关联样本');
});

test('Tauri 事件包装：starter_lineup 开启新会话（实机回归）', async () => {
  const r = rig(() => makeCapture());
  decisionSamplerTick(7, []);
  await settleMicrotasks();
  r.feed([cmd({ playerUin: 7, skillId: 7070290, syncEmpty: false, incomplete: false })]);
  decisionSamplerTick(7, []);
  await settleMicrotasks();

  const sid1 = decisionSamplerSessionIdForTest();
  assert.ok(sid1, '样本落盘后应有会话 id');
  const before = decisionSamplerSessionIdForTest();
  r.emit({ event: 'assistant://protocol-feed', id: 2, payload: { kind: 'starter_lineup' } });
  const sid2 = decisionSamplerSessionIdForTest();
  assert.ok(sid2);
  assert.notEqual(sid2, before, 'starter_lineup 应为新局开启新会话');
});

test('反馈分歧回合：不一致记录 turn（同回合去重/一致忽略）；新会话清空', () => {
  resetDecisionSamplerForTest();
  noteDecisionDivergence({
    turn: 3,
    stateFingerprint: 'fp-abc',
    chosenActionId: 'use_skill:0',
    chosenLabel: '相位移动',
    modelSource: 'llm',
    modelBestActionId: 'use_skill:2:light',
    modelBestAction: '齿轮切开（明）',
  });
  noteDecisionDivergence({
    turn: 3,
    stateFingerprint: 'fp-abc',
    chosenActionId: 'use_skill:0',
    chosenLabel: '相位移动',
    modelSource: 'llm',
    modelBestActionId: 'window_opens', // 同回合第二条不覆盖首条
    modelBestAction: 'other',
  });
  noteDecisionDivergence({
    turn: 5,
    stateFingerprint: 'fp-abc',
    chosenActionId: 'use_skill:0',
    chosenLabel: '相位移动',
    modelSource: 'engine',
    modelBestActionId: 'use_skill:0', // 一致 → 不记录
    modelBestAction: '相位移动',
  });
  noteDecisionDivergence({
    turn: 0,
    stateFingerprint: 'fp-abc',
    chosenActionId: 'x',
    chosenLabel: null,
    modelSource: 'engine',
    modelBestActionId: 'y',
    modelBestAction: 'y',
  });
  assert.deepEqual(recentDecisionDivergenceTurns(), [3]);
});
