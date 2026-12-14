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
  isLegalSkillRef,
  parseTeamGamescript,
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
