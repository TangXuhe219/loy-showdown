/**
 * ADR-460 D6：偏好对行组装纯逻辑单测（不触达 Tauri / wasm）。
 *
 * 覆盖口径：
 * - my 侧动作（技能 / 换人）→ action_id：精确、唯一变体、明暗歧义弃置；
 * - 比较口径去 `+resonance`；
 * - 无引擎首选 / user_actual 解析不出 ⇒ 整行 null（不留半行）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

await import('./panelReplayHooks.mjs');
const {
  actionIdsAgree,
  baseActionId,
  buildPreferencePairRow,
  resolveUserActual,
} = await import('../src/lib/advisorPreferencePairs.ts');

const skill = (name: string) => ({ kind: 'skill', skillName: name, switchToName: null });
const switchRow = (name: string) => ({ kind: 'switch', skillName: null, switchToName: name });

test('resolveUserActual：技能精确 / 唯一变体 / 明暗歧义', () => {
  const ids = { 火焰拳: 'use_skill:0', 冰冻拳: 'use_skill:1' };
  assert.equal(resolveUserActual([skill('火焰拳')], ids), 'use_skill:0');
  // 展示名带明/暗后缀 ⇒ 归一后唯一命中。
  assert.equal(resolveUserActual([skill('雷牙')], { '雷牙（明）': 'use_skill:2:light' }), 'use_skill:2:light');
  // 明 / 暗同名两变体 ⇒ 不猜，弃置。
  assert.equal(
    resolveUserActual([skill('雷牙')], { '雷牙（明）': 'use_skill:2:light', '雷牙（暗）': 'use_skill:2:dark' }),
    null,
  );
  // 协议名显式带分支 ⇒ 只匹配同分支。
  assert.equal(
    resolveUserActual(
      [skill('雷牙（暗）')],
      { '雷牙（明）': 'use_skill:2:light', '雷牙（暗）': 'use_skill:2:dark' },
    ),
    'use_skill:2:dark',
  );
  // 「应对！」前缀 / 系别后缀归一。
  assert.equal(resolveUserActual([skill('应对！火焰拳（火系）')], ids), 'use_skill:0');
});

test('resolveUserActual：基础动作与「＋共鸣」并存 ⇒ 取基础动作（协议不带共鸣语义）', () => {
  const ids = {
    火焰拳: 'use_skill:0',
    '火焰拳＋共鸣': 'use_skill:0+resonance',
    '换上·备用宠': 'switch_pet:3',
    '换上·备用宠＋共鸣': 'switch_pet:3+resonance',
  };
  assert.equal(resolveUserActual([skill('火焰拳')], ids), 'use_skill:0');
  assert.equal(resolveUserActual([switchRow('备用宠')], ids), 'switch_pet:3');
});

test('resolveUserActual：同回合有技能取最后一条；无技能取最后一条换人', () => {
  const ids = { 火焰拳: 'use_skill:0', 冰冻拳: 'use_skill:1', '换上·备用宠': 'switch_pet:3' };
  assert.equal(
    resolveUserActual([skill('火焰拳'), skill('冰冻拳')], ids),
    'use_skill:1',
  );
  assert.equal(resolveUserActual([switchRow('备用宠')], ids), 'switch_pet:3');
  assert.equal(resolveUserActual([{ kind: 'faint', skillName: null, switchToName: null }], ids), null);
});

test('baseActionId / actionIdsAgree：去 +resonance 后比较；无意见 ⇒ null', () => {
  assert.equal(baseActionId('use_skill:0+resonance'), 'use_skill:0');
  assert.equal(baseActionId('use_skill:1:dark'), 'use_skill:1:dark');
  assert.equal(actionIdsAgree('use_skill:0', 'use_skill:0+resonance'), true);
  assert.equal(actionIdsAgree('use_skill:0', 'use_skill:1'), false);
  assert.equal(actionIdsAgree('use_skill:0', null), null);
});

test('buildPreferencePairRow：三 pick 对齐 + llm_pick 可空', () => {
  const base = {
    ts: 123,
    session: 's1',
    seq: 4,
    turn: 2,
    fp: 'fp2',
    mode: 'deep' as const,
    enginePick: 'use_skill:0',
    enginePickIsActionId: true,
    llmPick: null,
    sufficiency: 'sufficient' as const,
    actionIds: { 火焰拳: 'use_skill:0', 冰冻拳: 'use_skill:1' },
  };
  const row = buildPreferencePairRow(base, [skill('火焰拳')]);
  assert.deepEqual(row, {
    ts: 123,
    session: 's1',
    seq: 4,
    turn: 2,
    fp: 'fp2',
    mode: 'deep',
    engine_pick: 'use_skill:0',
    llm_pick: null,
    user_actual: 'use_skill:0',
    agree_engine: true,
    agree_llm: null,
    sufficiency: 'sufficient',
  });
});

test('buildPreferencePairRow：engine_pick 展示名回退 ⇒ agree_engine=null（跨词法不判）', () => {
  const base = {
    ts: 123,
    session: 's1',
    seq: 4,
    turn: 2,
    fp: 'fp2',
    mode: 'deep' as const,
    enginePick: '火焰拳',
    enginePickIsActionId: false,
    llmPick: 'use_skill:0',
    sufficiency: 'sufficient' as const,
    actionIds: { 火焰拳: 'use_skill:0' },
  };
  const row = buildPreferencePairRow(base, [skill('火焰拳')]);
  assert.equal(row?.engine_pick, '火焰拳');
  assert.equal(row?.user_actual, 'use_skill:0');
  assert.equal(row?.agree_engine, null, '展示名回退必须记未知，不得伪造 false');
  assert.equal(row?.agree_llm, true);
});

test('buildPreferencePairRow：无引擎首选 / user_actual 解析不出 ⇒ null', () => {
  const input = {
    ts: 1,
    session: 's',
    seq: 1,
    turn: 1,
    fp: null,
    mode: 'explain' as const,
    enginePick: null,
    enginePickIsActionId: true,
    llmPick: null,
    sufficiency: null,
    actionIds: { 火焰拳: 'use_skill:0' },
  };
  assert.equal(buildPreferencePairRow(input, [skill('火焰拳')]), null);
  assert.equal(buildPreferencePairRow({ ...input, enginePick: 'use_skill:0' }, [skill('未知')]), null);
});
