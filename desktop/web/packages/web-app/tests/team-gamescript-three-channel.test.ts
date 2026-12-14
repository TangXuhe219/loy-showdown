/**
 * ADR-464 S2 三通道保真回归锁（CORR-LINEUP-020 同型预防；对齐 team-saved-spec-random 先例形态）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-gamescript-three-channel.test.ts
 *
 * 锁四件事：
 * 1. 云同步通道：assembleSavedTeamSpec 把 team.gameScript 原样落进 spec.game_script
 *    （恒发含 null = 无剧本；漏字段 = Android 一次同步冲掉 Web 写入的剧本）；
 * 2. 发布通道：parseLineupSnapshot 原样透传快照里的 game_script（读侧不改形）；
 * 3. 校验分级（契约 §3）：结构级拒收样例（步数/备注/旧 id 空间/白名单外道具/体积）逐类红；
 * 4. 读取态降级（契约 §4）：三态（missing / invalid_structure / ok+逐项降级标记）——
 *    goal_unknown / vocab_missing / member_unresolved / action_unresolved，不丢步不伪造。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台单测）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { assembleSavedTeamSpec } from '../src/api/teamSync.ts';
import { parseLineupSnapshot } from '../src/utils/lineupSnapshot.ts';
import type { Team, TeamSlot } from '../src/data/teamStore.ts';
import {
  GAMESCRIPT_MAX_BYTES,
  type GamescriptStepJson,
  type TeamGamescriptJson,
  changeGamescriptActionJoin,
  groupGamescriptActions,
  isLegalSkillRef,
  nextActionJoinOptions,
  normalizeActionJoins,
  parseTeamGamescript,
  splitGamescriptActions,
  validateGamescript,
} from '../src/data/teamGamescript.ts';

const SLOT: TeamSlot = {
  slotId: 's0',
  pet: { familyId: 78, name: '雪影娃娃', iconUrl: null, formId: 3431, nature: null, skills: [7160430] },
  slotType: 'normal',
  randomType: null,
};

function teamWith(gameScript: TeamGamescriptJson | null): Team {
  return {
    id: 't1',
    name: '剧本保真测试',
    slots: [SLOT],
    magicId: null,
    tags: [],
    description: '',
    isShared: false,
    updatedAt: 1_700_000_000_000,
    gameScript,
  };
}

const SCRIPT: TeamGamescriptJson = {
  schema: 'team_gamescript/v1',
  vocab_version: '2026-12-12.1',
  steps: [
    {
      goal: 'setup_leader_trait',
      member: { family_id: 78, form_id: 3431 },
      actions: [{ type: 'item', ref: '进化之力' }, { type: 'skill', ref: 7160430 }],
      note: '首领化触发雪影冰灵特性，压对面能耗',
    },
    { goal: 'sweep', member: null, actions: [{ type: 'switch_in' }], note: null },
  ],
};

// ── 1. 云同步通道（写侧单点 assembleSavedTeamSpec） ──────────────────────────

test('spec 通道：game_script 原样落 spec（逐字段保真）', () => {
  const spec = assembleSavedTeamSpec({
    team: teamWith(SCRIPT),
    pets: [],
    petNames: ['雪影娃娃'],
    packVersion: 'test',
    resonanceMagic: null,
  });
  assert.deepEqual(spec.game_script, SCRIPT, 'game_script 必须随 spec 上云（漏字段=同步冲掉剧本）');
  // 原样透传：JSON 序列化后与原值等价（无重整形/无键序敏感字段丢失）
  assert.equal(JSON.stringify(spec.game_script), JSON.stringify(SCRIPT));
});

test('spec 通道：无剧本 = 恒发 null（显式「无剧本」防「缺省=未实现」误读）', () => {
  const spec = assembleSavedTeamSpec({
    team: teamWith(null),
    pets: [],
    petNames: [],
    packVersion: 'test',
    resonanceMagic: null,
  });
  assert.equal(spec.game_script, null);
  assert.ok('game_script' in spec, 'game_script 键必须显式存在');
});

// ── 2. 发布通道（读侧 parseLineupSnapshot） ─────────────────────────────────

test('快照通道：parseLineupSnapshot 原样透传 game_script', () => {
  const snap = JSON.stringify({ members: [{ slot_index: 0, pet_name: '雪影娃娃' }], game_script: SCRIPT });
  const parsed = parseLineupSnapshot(snap);
  assert.deepEqual(parsed.game_script, SCRIPT);
  // 渲染层可对其再做严格解析
  const gs = parseTeamGamescript(parsed.game_script as TeamGamescriptJson);
  assert.equal(gs.status, 'ok');
});

test('快照通道：旧快照无 game_script = undefined（无剧本区，不伪造）', () => {
  const parsed = parseLineupSnapshot(JSON.stringify({ members: [{ slot_index: 0, pet_name: '迪莫' }] }));
  assert.equal(parsed.game_script, undefined);
});

// ── 3. 写门：结构级校验逐类红（契约 §3 编辑态） ─────────────────────────────

const legalStep: GamescriptStepJson = {
  goal: 'sweep',
  member: null,
  actions: [{ type: 'skill', ref: 7160430 }],
  note: null,
};

test('写门：合法两步剧本零错误', () => {
  assert.deepEqual(validateGamescript(SCRIPT), []);
});

test('写门：步数超上限（9 步）红', () => {
  const gs = { schema: 'team_gamescript/v1', vocab_version: 'v', steps: Array.from({ length: 9 }, () => legalStep) };
  assert.ok(validateGamescript(gs).some((e) => e.includes('步数')));
});

test('写门：note 超 200 字红', () => {
  const gs = {
    schema: 'team_gamescript/v1',
    vocab_version: 'v',
    steps: [{ ...legalStep, note: '长'.repeat(201) }],
  };
  assert.ok(validateGamescript(gs).some((e) => e.includes('备注')));
});

test('写门：技能 ref 落旧 id 空间（7999xxx）红', () => {
  assert.equal(isLegalSkillRef(7999184), false, '7999xxx 旧 id 必须拒收');
  assert.equal(isLegalSkillRef(9000001), false, '9000xxx 必须拒收');
  assert.equal(isLegalSkillRef(7160430), true);
  const gs = {
    schema: 'team_gamescript/v1',
    vocab_version: 'v',
    steps: [{ ...legalStep, actions: [{ type: 'skill', ref: 7999184 }] }],
  };
  assert.ok(validateGamescript(gs).some((e) => e.includes('7999xxx')));
});

test('写门：道具自由输入合法（2026-12-12 裁定：清单降级为提示）；空 ref 红', () => {
  // 自定义道具名 = 合法写入（读取态才按常用清单标 action_unresolved）
  const custom = {
    schema: 'team_gamescript/v1',
    vocab_version: 'v',
    steps: [{ ...legalStep, actions: [{ type: 'item', ref: '回血药' }] }],
  };
  assert.deepEqual(validateGamescript(custom), []);
  const empty = {
    schema: 'team_gamescript/v1',
    vocab_version: 'v',
    steps: [{ ...legalStep, actions: [{ type: 'item', ref: '  ' }] }],
  };
  assert.ok(validateGamescript(empty).some((e) => e.includes('道具名不能为空')));
});

test('写门：体积超 4KB 红', () => {
  const gs = {
    schema: 'team_gamescript/v1',
    vocab_version: 'v',
    steps: [{ ...legalStep, note: '长'.repeat(GAMESCRIPT_MAX_BYTES) }],
  };
  assert.ok(validateGamescript(gs).some((e) => e.includes('体积')));
});

// ── 4. 读门：三态 + 逐项降级（契约 §4） ─────────────────────────────────────

const VOCAB = {
  version: '2026-12-12.1',
  goals: [
    { id: 'setup_leader_trait', name: '首领化铺场', definition: '' },
    { id: 'sweep', name: '进攻', definition: '' },
  ],
};

test('读门：缺字段 = missing（无剧本区）', () => {
  assert.equal(parseTeamGamescript(null).status, 'missing');
  assert.equal(parseTeamGamescript(undefined).status, 'missing');
});

test('读门：schema 错 / steps 非数组 = invalid_structure（不渲染剧本区）', () => {
  assert.equal(parseTeamGamescript({ schema: 'other', steps: [] }).status, 'invalid_structure');
  assert.equal(parseTeamGamescript({ schema: 'team_gamescript/v1', steps: 'x' }).status, 'invalid_structure');
  assert.equal(parseTeamGamescript({ schema: 'team_gamescript/v1', steps: [42] }).status, 'invalid_structure');
});

test('读门：合法剧本正常解析（goal 命中词表出中文名）', () => {
  const r = parseTeamGamescript(SCRIPT, { vocab: VOCAB });
  assert.equal(r.status, 'ok');
  assert.equal(r.steps[0].goalName, '首领化铺场');
  assert.equal(r.steps[0].issues.length, 0);
  // switch_in 无 ref：parse 层 label=null（展示文案由渲染层出），且不标 unresolved
  assert.equal(r.steps[1].actions[0].label, null);
  assert.equal(r.steps[1].actions[0].unresolved, false);
});

test('读门：goal 存词表中文名也能归一到规范 id（编辑器存名 → 引擎消费要 id）', () => {
  const gs: TeamGamescriptJson = {
    schema: 'team_gamescript/v1',
    vocab_version: '2026-12-12.1',
    steps: [
      { ...legalStep, goal: '首领化铺场' },
      { ...legalStep, goal: ' 进攻 ' },
    ],
  };
  const r = parseTeamGamescript(gs, { vocab: VOCAB });
  assert.equal(r.steps[0].goalId, 'setup_leader_trait');
  assert.equal(r.steps[0].goalName, '首领化铺场');
  assert.deepEqual(r.steps[0].issues, [], '中文名命中不得再误标 goal_unknown');
  assert.equal(r.steps[1].goalId, 'sweep', '首尾空白容忍');
});

test('读门：goal 不在词表 = goal_unknown（显示原 id，不丢步）', () => {
  const gs: TeamGamescriptJson = {
    schema: 'team_gamescript/v1',
    vocab_version: '2026-12-12.1',
    steps: [{ ...legalStep, goal: 'retired_goal' }],
  };
  const r = parseTeamGamescript(gs, { vocab: VOCAB });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.steps[0].issues, ['goal_unknown']);
  assert.equal(r.steps[0].goal, 'retired_goal');
});

test('读门：词表缺失 = vocab_missing（全部 goal 面，显式降级不 500）', () => {
  const r = parseTeamGamescript(SCRIPT, { vocab: null });
  assert.equal(r.status, 'ok');
  assert.ok(r.steps.every((s) => s.issues.includes('vocab_missing')));
});

test('读门：成员不在队内 = member_unresolved（标注，不静默丢步）', () => {
  const r = parseTeamGamescript(SCRIPT, {
    vocab: VOCAB,
    isMemberKnown: (m) => !(m.family_id === 78),
  });
  assert.deepEqual(r.steps[0].issues, ['member_unresolved']);
  assert.equal(r.steps[0].memberResolved, false);
  assert.equal(r.steps[1].memberResolved, null, 'member=null 的泛步骤不标');
});

test('读门：技能查无 / 旧 id = action_unresolved（其余部分照常渲染）', () => {
  const gs: TeamGamescriptJson = {
    schema: 'team_gamescript/v1',
    vocab_version: 'v',
    steps: [
      {
        goal: 'sweep',
        member: null,
        actions: [{ type: 'skill', ref: 9999999 }, { type: 'skill', ref: 7160430 }, { type: 'item', ref: '回血药' }],
        note: null,
      },
    ],
  };
  const r = parseTeamGamescript(gs, { vocab: VOCAB, skillNameById: new Map([[7160430, '冬至']]) });
  assert.equal(r.status, 'ok');
  const acts = r.steps[0].actions;
  assert.equal(acts[0].unresolved, true);
  assert.equal(acts[1].unresolved, false);
  assert.equal(acts[1].label, '冬至');
  // 自定义道具名：照常显示名称本身，仅标 action_unresolved（消费端可能无法执行，不丢不拦）
  assert.equal(acts[2].unresolved, true);
  assert.equal(acts[2].label, '回血药');
  assert.equal(r.steps[0].note, null);
});

// ── 5. 契约 v1.3：动作关系 join + 步骤并列做法 routes/routeRelation ──────────

test('动作关系分组：顺序/或者/并列连续组（组间顺序）', () => {
  const groups = groupGamescriptActions([
    { type: 'item', ref: 'A' },
    { type: 'item', ref: 'B', join: 'or' },
    { type: 'item', ref: 'C', join: 'or' },
    { type: 'switch_in' },
    { type: 'item', ref: 'D', join: 'all' },
  ]);
  assert.deepEqual(
    groups.map((g) => [g.relation, g.actions.map((a) => a.ref ?? a.type)]),
    [
      ['or', ['A', 'B', 'C']],
      ['all', ['switch_in', 'D']],
    ],
  );
});

test('追加动作的允许关系集合：关系组内只能沿用同关系或顺序另起组', () => {
  assert.deepEqual(nextActionJoinOptions([]), ['seq']);
  assert.deepEqual(
    nextActionJoinOptions([{ type: 'item', ref: 'A' }]),
    ['seq', 'or', 'all'],
    '末尾是单个顺序动作：可与它组成 或者/并列 组',
  );
  assert.deepEqual(
    nextActionJoinOptions([
      { type: 'item', ref: 'A' },
      { type: 'item', ref: 'B', join: 'or' },
    ]),
    ['seq', 'or'],
    '末尾在或者组内：只能顺序另起组或继续 或者（不能混入 并列）',
  );
  assert.deepEqual(
    nextActionJoinOptions([
      { type: 'switch_in' },
      { type: 'item', ref: 'D', join: 'all' },
    ]),
    ['seq', 'all'],
  );
});

test('步骤拆分：只能在顺序边界拆，不拆开 或者/并列 组；拆出段首动作 join 归位 seq', () => {
  const actions = [
    { type: 'item' as const, ref: 'A' },
    { type: 'skill' as const, ref: 7160430 },
    { type: 'skill' as const, ref: 7001120, join: 'or' as const },
    { type: 'switch_in' as const },
  ];
  // 在 index 2（或组中间）拆 → 拒绝
  assert.equal(splitGamescriptActions(actions, 2), null);
  // 在 index 1（顺序边界）拆：A | 冬至 或 超维投射 → 换入
  const at1 = splitGamescriptActions(actions, 1);
  assert.ok(at1);
  assert.deepEqual(at1[0], [{ type: 'item', ref: 'A' }]);
  assert.deepEqual(at1[1], [
    { type: 'skill', ref: 7160430 },
    { type: 'skill', ref: 7001120, join: 'or' },
    { type: 'switch_in' },
  ]);
  // 首尾/越界拒绝
  assert.equal(splitGamescriptActions(actions, 0), null);
  assert.equal(splitGamescriptActions(actions, 4), null);
});

test('写门 v1.3：动作关系 join 合法分组零错误；首动作/混合/非法值红', () => {
  const base = {
    schema: 'team_gamescript/v1',
    vocab_version: 'v',
  };
  const ok = {
    ...base,
    steps: [
      {
        goal: 'x',
        member: null,
        note: null,
        actions: [
          { type: 'item', ref: '愿力强化' },
          { type: 'skill', ref: 7160430, join: 'or' },
          { type: 'skill', ref: 7160431, join: 'or' },
          { type: 'switch_in' },
          { type: 'item', ref: '进化之力', join: 'all' },
          { type: 'item', ref: '愿力强化', join: 'all' },
        ],
      },
    ],
  };
  assert.deepEqual(validateGamescript(ok), []);
  const firstNonSeq = {
    ...base,
    steps: [{ goal: 'x', member: null, note: null, actions: [{ type: 'switch_in', join: 'or' }] }],
  };
  assert.ok(validateGamescript(firstNonSeq).some((e) => e.includes('第一个动作')));
  const mixed = {
    ...base,
    steps: [
      {
        goal: 'x',
        member: null,
        note: null,
        actions: [
          { type: 'switch_in' },
          { type: 'switch_in', join: 'or' },
          { type: 'switch_in', join: 'all' },
        ],
      },
    ],
  };
  assert.ok(validateGamescript(mixed).some((e) => e.includes('关系必须一致')));
  const bad = {
    ...base,
    steps: [{ goal: 'x', member: null, note: null, actions: [{ type: 'switch_in', join: 'xor' }] }],
  };
  assert.ok(validateGamescript(bad).some((e) => e.includes('join')));
});

test('写门/读门 v1.3：步骤并列做法 routes + routeRelation + 旧 alts 兼容', () => {
  const gs = {
    schema: 'team_gamescript/v1',
    vocab_version: 'v',
    steps: [
      {
        goal: 'setup',
        member: { family_id: 78, form_id: 3431 },
        actions: [{ type: 'item', ref: '进化之力' }],
        routes: [
          {
            label: '也可以先上蓝鸟',
            member: { family_id: 79 },
            actions: [{ type: 'skill', ref: 7160430 }],
            note: '要点',
          },
          { label: '文字做法' },
        ],
        routeRelation: 'all',
        alts: ['旧文字并列'],
        note: null,
      },
    ],
  };
  assert.deepEqual(validateGamescript(gs), []);
  const r = parseTeamGamescript(gs as unknown as TeamGamescriptJson, {
    vocab: null,
    skillNameById: new Map([[7160430, '冬至']]),
  });
  assert.equal(r.status, 'ok');
  const step = r.steps[0];
  assert.equal(step.routeRelation, 'all');
  assert.equal(step.routes.length, 3, '2 条结构化做法 + 1 条旧 alts 兼容');
  assert.equal(step.routes[0].label, '也可以先上蓝鸟');
  assert.equal(step.routes[0].actions[0].label, '冬至');
  assert.equal(step.routes[0].actions[0].unresolved, false);
  assert.equal(step.routes[1].legacyText, false);
  assert.equal(step.routes[2].legacyText, true);
  assert.equal(step.routes[2].label, '旧文字并列');
  assert.deepEqual(step.alts, ['旧文字并列']);

  // 动作 join 读门归一（非 seq 才写回 action.join）
  const withJoin = parseTeamGamescript(
    {
      schema: 'team_gamescript/v1',
      vocab_version: 'v',
      steps: [
        {
          goal: 'x',
          member: null,
          actions: [
            { type: 'item', ref: 'A' },
            { type: 'item', ref: 'B', join: 'or' },
            { type: 'item', ref: 'C', join: 'xor' },
          ],
          note: null,
        },
      ],
    },
    { vocab: null },
  );
  assert.equal(withJoin.steps[0].actions[1].join, 'or');
  assert.equal(withJoin.steps[0].actions[2].join, 'seq', '非法 join 读取态降级 seq');
  assert.ok(withJoin.steps[0].issues.includes('relation_invalid'));

  // 非法 routeRelation 写门红
  const badRelation = {
    ...gs,
    steps: [{ ...gs.steps[0], routeRelation: 'xor' }],
  };
  assert.ok(validateGamescript(badRelation).some((e) => e.includes('routeRelation')));
});

test('读门 E1：任一步畸形 → 整份 invalid_structure（后续合法步不得被保留成 ok）', () => {
  const r = parseTeamGamescript({
    schema: 'team_gamescript/v1',
    steps: [42, legalStep],
  });
  assert.equal(r.status, 'invalid_structure');
  assert.equal(r.steps.length, 0);
});

test('normalizeActionJoins 清洗非法 join 值（剥离为 seq，不把脏值留在写门）', () => {
  const dirty = [
    { type: 'item', ref: 'A' },
    { type: 'item', ref: 'B', join: 'xor' },
  ] as unknown as Parameters<typeof normalizeActionJoins>[0];
  const out = normalizeActionJoins(dirty);
  assert.deepEqual(out, [
    { type: 'item', ref: 'A' },
    { type: 'item', ref: 'B' },
  ]);
  assert.deepEqual(
    validateGamescript({ schema: 'team_gamescript/v1', steps: [{ goal: 'x', member: null, actions: out, note: null }] }),
    [],
  );
});

test('changeGamescriptActionJoin：组内改关系整组切换；改 seq 拆组', () => {
  const actions = [
    { type: 'item', ref: 'A' },
    { type: 'item', ref: 'B', join: 'or' },
    { type: 'item', ref: 'C', join: 'or' },
  ] as unknown as GamescriptStepJson['actions'];
  const changed = changeGamescriptActionJoin(actions, 1, 'all');
  assert.deepEqual(changed, [
    { type: 'item', ref: 'A' },
    { type: 'item', ref: 'B', join: 'all' },
    { type: 'item', ref: 'C', join: 'all' },
  ]);
  const split = changeGamescriptActionJoin(actions, 1, 'seq');
  assert.deepEqual(split, [
    { type: 'item', ref: 'A' },
    { type: 'item', ref: 'B' },
    { type: 'item', ref: 'C', join: 'or' },
  ]);
});
