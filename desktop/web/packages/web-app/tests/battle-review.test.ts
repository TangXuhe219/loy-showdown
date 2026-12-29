/**
 * 对局复盘剧本 `battle_review/v1` 提示词/校验单测（ADR-493 · D2/D8）
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-review.test.ts
 *
 * 覆盖：
 * - 提示词：system ≤1000 字；只喂可信队卡步骤且保留原 step_index
 * - 校验：合法输出通过并补齐 metadata/digest_hash；非法证据引用/编造 mvp/未知字段拒收
 * - 分享卡 bullet 数值回查失败只丢该 bullet（warnings），不整份拒绝
 * - 候选打法：when.status=explicit 拒收；合法 inferred 草稿通过
 * - 无队卡快照时 plan_comparison 必须为 null
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { BattleRecord } from '../src/data/battleRecordStore.ts';
import type { ReplayFrame } from '../src/data/replayStore.ts';
import { buildBattleDigest } from '../src/core/battleDigest.ts';
import {
  buildBattleReviewPrompt,
  buildDeterministicShare,
  parseBattleReview,
  trustedTeamScriptSteps,
  BATTLE_REVIEW_PROMPT_VERSION,
  type BattleReviewParseMeta,
} from '../src/core/battleReview.ts';

const snapshot = (names: string[]): string =>
  JSON.stringify({ pets: names.map((name) => ({ name })) });

function makeDigest() {
  const battle: BattleRecord = {
    id: 'gb_1001',
    playerName: '我方',
    opponentName: '对手',
    result: 'win',
    totalTurns: 2,
    endReason: 'all_pets_fainted',
    endedAt: Date.UTC(2026, 11, 15, 12, 0),
    turns: [
      {
        turn: 1,
        events: [],
        structuredActions: [
          { side: 'my', kind: 'skill', text: '我方 花衣蝶 使用 蝶舞' },
          { side: 'enemy', kind: 'damage', text: '敌方 龙息帕尔 受到 535 点伤害', damage: 535, hpAfter: 0 },
        ],
      },
      {
        turn: 2,
        events: [],
        structuredActions: [
          { side: 'my', kind: 'skill', text: '我方 恶魔红钻 使用 应对！虫击' },
          { side: 'enemy', kind: 'damage', text: '敌方 龙息帕尔 受到 1178 点伤害', damage: 1178, hpAfter: 0 },
        ],
      },
    ],
    myTeamSnapshot: snapshot(['花衣蝶', '恶魔红钻']),
    opponentTeamSnapshot: snapshot(['怖哭菇', '龙息帕尔']),
    matchType: 'assistant_sim',
    battleId: '1001',
  };
  const frames: ReplayFrame[] = [
    {
      turn: 1,
      weather: null,
      weatherTurns: 0,
      my: { playerName: '我方', currentIndex: 0, pets: [] },
      opp: { playerName: '对手', currentIndex: 0, pets: [] },
      truth: {
        my: { activeName: '花衣蝶', hpByName: {}, energyByName: {} },
        opp: { activeName: '龙息帕尔', hpByName: {}, energyByName: {} },
      },
      actions: [],
      shadow: { available: true },
    },
    {
      turn: 2,
      weather: null,
      weatherTurns: 0,
      my: { playerName: '我方', currentIndex: 0, pets: [] },
      opp: { playerName: '对手', currentIndex: 0, pets: [] },
      truth: {
        my: { activeName: '恶魔红钻', hpByName: {}, energyByName: {} },
        opp: { activeName: '龙息帕尔', hpByName: {}, energyByName: {} },
      },
      actions: [],
      shadow: { available: true },
    },
  ];
  return buildBattleDigest(battle, frames, { platform: 'web' });
}

function validReviewJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: 'battle_review/v1',
    summary: {
      one_liner: '恶魔红钻翻盘',
      win_condition: 'R2 击杀龙息帕尔',
      key_rounds: [{ turn: 2, reason: '击杀核心', evidence: [{ turn: 2, action_index: 1 }] }],
    },
    rounds: [
      {
        turn: 2,
        my_action: '恶魔红钻 使用 应对！虫击',
        opp_action: '龙息帕尔 行动',
        outcome: '击杀龙息帕尔',
        my_intent: { text: '抓住窗口击杀', confidence: 'medium', source: 'inferred' },
        opp_intent: null,
        turning_point: true,
        evidence: [{ turn: 2, action_index: 1 }],
      },
    ],
    insights: { my_mistakes: [], opp_mistakes: [], if_replay: [] },
    plan_comparison: null,
    candidate_advice: [],
    share: {
      headline: '恶魔红钻单核翻盘',
      bullets: [{ text: 'R2 1178 击杀龙息帕尔', evidence: [{ turn: 2, action_index: 1 }] }],
      mvp_name: '恶魔红钻',
    },
    warnings: [],
    ...overrides,
  });
}

function meta(overrides: Partial<BattleReviewParseMeta> = {}): BattleReviewParseMeta {
  return {
    generatedAt: '2026-12-16T00:00:00.000Z',
    generator: { provider: 'openai_chat', model: 'm', profile_id: 'p1', approx_tokens: 123 },
    ...overrides,
  };
}

test('提示词：system ≤1000 字；只喂可信步骤且保留原 step_index', () => {
  const digest = makeDigest();
  const teamScript = {
    schema: 'team_gamescript/v1',
    steps: [
      { goal: '开局压能', description: '可信步骤（无条件）', actions: [] },
      {
        goal: '看情况',
        description: '未确认条件步骤',
        when: { text: '有盾点盾', status: 'inferred', expr: { kind: 'self_defense_skill_ready' } },
        actions: [],
      },
      { goal: '收尾', description: '第三可信步骤', actions: [] },
    ],
  };
  const trusted = trustedTeamScriptSteps(teamScript);
  assert.equal(trusted!.totalSteps, 3);
  assert.deepEqual(trusted!.steps.map((s) => s.step_index), [0, 2]);

  const doc = buildBattleReviewPrompt(digest, {
    teamScript,
    teamScriptSnapshotHash: 'sha256:abc',
  });
  assert.equal(doc.promptVersion, BATTLE_REVIEW_PROMPT_VERSION);
  assert.ok(Array.from(doc.system).length <= 1000, `system 超长：${Array.from(doc.system).length}`);
  assert.match(doc.user, /battle_digest\/v1/);
  // 2026-12-16 实机修复：输出契约嵌套字段必须进上下文（模型才能稳定命中 parseBattleReview）
  for (const field of ['"one_liner"', '"key_rounds"', '"my_action"', '"turning_point"', '"my_mistakes"', '"plan_comparison"', '"candidate_advice"', '"mvp_name"']) {
    assert.ok(doc.user.includes(field), `prompt user 缺契约字段 ${field}`);
  }
  assert.match(doc.user, /"step_index":0/);
  assert.match(doc.user, /"step_index":2/);
  assert.doesNotMatch(doc.user, /"step_index":1/);
});

test('合法输出通过：补齐 metadata + digest_hash；实体/证据校验生效', async () => {
  const digest = makeDigest();
  const res = await parseBattleReview(validReviewJson(), digest, meta());
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.review.schema, 'battle_review/v1');
  assert.equal(res.review.prompt_version, BATTLE_REVIEW_PROMPT_VERSION);
  assert.equal(res.review.generated_at, '2026-12-16T00:00:00.000Z');
  assert.equal(res.review.generator.provider, 'openai_chat');
  assert.match(res.review.source.digest_hash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(res.review.source.team_script_snapshot_hash, null);
  assert.equal(res.review.share.mvp_name, '恶魔红钻');
  assert.equal(res.review.source.coverage.protocol_truth, true);
});

test('证据引用越界 / 编造 mvp / 未知顶层字段 → 整份拒收', async () => {
  const digest = makeDigest();
  const badEvidence = validReviewJson({
    summary: {
      one_liner: 'x',
      win_condition: 'y',
      key_rounds: [{ turn: 9, reason: 'z', evidence: [{ turn: 9 }] }],
    },
  });
  const r1 = await parseBattleReview(badEvidence, digest, meta());
  assert.equal(r1.ok, false);

  const badMvp = validReviewJson({
    share: {
      headline: 'h',
      bullets: [],
      mvp_name: '怖哭菇', // 快照有但未实际出场
    },
  });
  const r2 = await parseBattleReview(badMvp, digest, meta());
  assert.equal(r2.ok, false);

  const unknownKey = JSON.parse(validReviewJson()) as Record<string, unknown>;
  unknownKey.extra = 1;
  const r3 = await parseBattleReview(JSON.stringify(unknownKey), digest, meta());
  assert.equal(r3.ok, false);
});

test('分享卡 bullet 数值回查失败：只丢该 bullet，记 warning，不整份拒收', async () => {
  const digest = makeDigest();
  const raw = validReviewJson({
    share: {
      headline: '恶魔红钻单核翻盘',
      bullets: [
        { text: 'R2 9999 击杀龙息帕尔', evidence: [{ turn: 2, action_index: 1 }] },
        { text: 'R2 1178 击杀龙息帕尔', evidence: [{ turn: 2, action_index: 1 }] },
      ],
      mvp_name: '恶魔红钻',
    },
  });
  const res = await parseBattleReview(raw, digest, meta());
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.review.share.bullets.length, 1);
  assert.match(res.review.share.bullets[0].text, /1178/);
  assert.ok(res.review.warnings.some((w) => w.includes('数值回查')));
});

test('候选打法：when.status=explicit 拒收；合法 inferred 草稿通过', async () => {
  const digest = makeDigest();
  const draft = {
    goal: '开局压能',
    description: '',
    member: null,
    actions: [{ type: 'skill', ref: 7160430 }],
  };
  const explicitRaw = validReviewJson({
    candidate_advice: [
      {
        target: 'team_gamescript',
        kind: 'step_draft',
        draft: {
          ...draft,
          when: { text: '有盾点盾', status: 'explicit', expr: { kind: 'self_defense_skill_ready' } },
        },
        rationale: 'R2 调整',
        evidence: [{ turn: 2 }],
        trust: 'inferred',
      },
    ],
  });
  const r1 = await parseBattleReview(explicitRaw, digest, meta());
  assert.equal(r1.ok, false);

  const inferredRaw = validReviewJson({
    candidate_advice: [
      {
        target: 'team_gamescript',
        kind: 'step_draft',
        draft: {
          ...draft,
          when: { text: '有盾点盾', status: 'inferred', expr: { kind: 'self_defense_skill_ready' } },
        },
        rationale: 'R2 调整',
        evidence: [{ turn: 2 }],
        trust: 'inferred',
      },
    ],
  });
  const r2 = await parseBattleReview(inferredRaw, digest, meta());
  assert.equal(r2.ok, true, r2.ok ? '' : r2.errors.join('; '));
  if (r2.ok) {
    assert.equal(r2.review.candidate_advice.length, 1);
    assert.equal(r2.review.candidate_advice[0].trust, 'inferred');
  }
});

test('无队卡快照时 plan_comparison 非 null → 拒收；有快照且下标合法 → 通过', async () => {
  const digest = makeDigest();
  const raw = validReviewJson({
    plan_comparison: [
      { step_index: 0, goal: '开局压能', status: 'followed', actual_turns: [1], note: '照计划' },
    ],
  });
  const r1 = await parseBattleReview(raw, digest, meta());
  assert.equal(r1.ok, false);

  const teamScript = {
    schema: 'team_gamescript/v1',
    steps: [{ goal: '开局压能', description: '', member: null, actions: [] }],
  };
  const r2 = await parseBattleReview(
    raw,
    digest,
    meta({ teamScript, teamScriptSnapshotHash: 'sha256:snap' }),
  );
  assert.equal(r2.ok, true, r2.ok ? '' : r2.errors.join('; '));
  if (r2.ok) {
    assert.equal(r2.review.plan_comparison?.length, 1);
    assert.equal(r2.review.source.team_script_snapshot_hash, 'sha256:snap');
  }
});

test('洞察信号：tactical_patterns / condition_gaps 合法保留，非法 evidence 整份拒收', async () => {
  const digest = makeDigest();
  const raw = validReviewJson({
    insights: {
      my_mistakes: [],
      opp_mistakes: [],
      if_replay: [],
      tactical_patterns: [
        { text: '换入后连续应对反打', relation_to_plan: 'new', evidence: [{ turn: 2, action_index: 1 }] },
      ],
      condition_gaps: [
        { text: '对手能量高时压能', suggested_goal: null, evidence: [{ turn: 1 }] },
      ],
    },
  });
  const ok = await parseBattleReview(raw, digest, meta());
  assert.equal(ok.ok, true, ok.ok ? '' : ok.errors.join('; '));
  if (ok.ok) {
    assert.equal(ok.review.insights.tactical_patterns?.[0].relation_to_plan, 'new');
    assert.equal(ok.review.insights.condition_gaps?.[0].suggested_goal, null);
  }
  const bad = validReviewJson({
    insights: {
      my_mistakes: [],
      opp_mistakes: [],
      if_replay: [],
      tactical_patterns: [{ text: 'x', relation_to_plan: 'new', evidence: [{ turn: 99 }] }],
    },
  });
  const r2 = await parseBattleReview(bad, digest, meta());
  assert.equal(r2.ok, false);
});

test('弱模型 JSON 修复：字符串内裸换行/制表符可被安全转义后通过', async () => {
  const digest = makeDigest();
  const good = validReviewJson();
  // 模型常把输出里的换行/制表符直接写进 JSON 字符串（未转义 \n），旧实现直接判 invalid_json
  const rawControl = good.replace('恶魔红钻翻盘', '恶魔红钻\n翻盘\t收尾');
  const r = await parseBattleReview(rawControl, digest, meta());
  assert.equal(r.ok, true, JSON.stringify(r));
  if (r.ok) assert.match(r.review.summary.one_liner, /翻盘/);
});

test('确定性分享亮点回退：只用 digest 事实、带合法证据引用', () => {
  const digest = makeDigest();
  const share = buildDeterministicShare(digest);
  assert.match(share.headline, /胜利/);
  assert.ok(share.bullets.length >= 1);
  const turns = new Set(digest.rounds.map((r) => r.turn));
  for (const b of share.bullets) {
    assert.ok(turns.has(b.evidence[0].turn));
  }
  assert.equal(share.mvp_name, null);
});

// 2026-12-29 v3：user 上下文新增【域语义】块——进化之力=首领化、同回合换人+进化=同一精灵
// 连体动作（消解「双名主体歧义」；配合 digest 进化行确定性标注）。
test('域语义块进 user 上下文（prompt v3）；system 预算不涨', () => {
  const doc = buildBattleReviewPrompt(makeDigest());
  assert.equal(doc.promptVersion, 'battle-review-v3');
  assert.equal(doc.promptVersion, BATTLE_REVIEW_PROMPT_VERSION);
  assert.match(doc.user, /【域语义/);
  assert.match(doc.user, /进化之力 = 首领化/);
  assert.match(doc.user, /同一精灵的连体动作/);
  assert.match(doc.user, /变形前后两个名字指同一只精灵/);
  // 域语义只进 user（system 走服务端 question 闸 1000 字符），不挤占短指令预算
  assert.ok(Array.from(doc.system).length <= 1000, `system 超长：${Array.from(doc.system).length}`);
  assert.ok(!doc.system.includes('域语义'), '域语义块不应进 system');
});
