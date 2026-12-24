/**
 * 对局结束轻量反馈抽样单测（频率 / 问题挑选 / 提交文本）
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/post-battle-feedback.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, v);
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};

const {
  beijingDayKey,
  buildPostBattleFeedbackQuestion,
  buildRecordFeedbackQuestion,
  buildFeedbackSubmissionText,
  isFeedbackPromptEligible,
  loadPostBattleFeedbackState,
  noteFeedbackDeclined,
  noteFeedbackPromptShown,
  noteFeedbackSubmitted,
  resetPostBattleFeedbackState,
  loadPostBattleFeedbackState: loadState,
  setPostBattleDivergenceProvider,
  readPostBattleDivergenceTurns,
} = await import('../src/service/postBattleFeedback.ts');

function makeBattle(turns: Array<{ turn: number; actions: Array<{ side: 'my' | 'enemy'; kind: string; text: string }> }>) {
  return {
    id: 'gb_123',
    playerName: '我方',
    opponentName: '对手',
    result: 'win',
    totalTurns: turns.length,
    endReason: 'protocol_settle',
    endedAt: 1_700_000_000_000,
    turns: turns.map((t) => ({ turn: t.turn, events: [], structuredActions: t.actions })),
  } as never;
}

test('频率：每天最多 1 次；提交 1 次→3 天、≥2 次→1 天；拒绝 14/30 天', () => {
  resetPostBattleFeedbackState('u1');
  const base = Date.UTC(2026, 11, 25, 4, 0, 0); // 北京 12:00
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base), true);
  // 展示后当天不再弹，7 天后可再弹
  noteFeedbackPromptShown('u1', base);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 3600_000), false);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 7 * 86400_000 + 1), true);
  // 提交第 1 次 → 3 天
  noteFeedbackSubmitted('u1', base);
  assert.equal(loadState('u1').acceptCount, 1);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 2 * 86400_000), false);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 3 * 86400_000 + 1), true);
  // 提交第 2 次 → 1 天
  noteFeedbackSubmitted('u1', base + 3 * 86400_000);
  assert.equal(loadState('u1').acceptCount, 2);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 3 * 86400_000 + 86400_000 + 1), true);
  // 拒绝：首次 14 天，连续 2 次 30 天
  noteFeedbackPromptShown('u1', base + 20 * 86400_000);
  noteFeedbackDeclined('u1', base + 20 * 86400_000);
  assert.equal(loadState('u1').declineStreak, 1);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 20 * 86400_000 + 13 * 86400_000), false);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 20 * 86400_000 + 14 * 86400_000 + 1), true);
  noteFeedbackPromptShown('u1', base + 40 * 86400_000);
  noteFeedbackDeclined('u1', base + 40 * 86400_000);
  assert.equal(loadState('u1').declineStreak, 2);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 40 * 86400_000 + 29 * 86400_000), false);
  assert.equal(isFeedbackPromptEligible(loadState('u1'), base + 40 * 86400_000 + 30 * 86400_000 + 1), true);
  // 提交后重置拒绝计数
  noteFeedbackSubmitted('u1', base + 80 * 86400_000);
  assert.equal(loadState('u1').declineStreak, 0);
});

test('北京时间跨日：UTC 16:00 后归入次日', () => {
  assert.equal(beijingDayKey(Date.UTC(2026, 11, 24, 15, 59, 0)), '2026-12-24');
  assert.equal(beijingDayKey(Date.UTC(2026, 11, 24, 16, 0, 0)), '2026-12-25');
});

test('问题挑选：无总结时优先连续换人片段，否则取记录回合', () => {
  const battle = makeBattle([
    { turn: 1, actions: [{ side: 'my', kind: 'skill', text: '我方 花衣蝶 使用 蝶舞' }] },
    { turn: 6, actions: [{ side: 'my', kind: 'switch', text: '我方 换上·恶魔红钻' }] },
    { turn: 7, actions: [{ side: 'my', kind: 'switch', text: '我方 换上·铠甲虫' }] },
  ]);
  const q = buildRecordFeedbackQuestion(battle as never);
  assert.ok(q);
  assert.equal(q!.turnStart, 6);
  assert.equal(q!.turnEnd, 7);
  assert.equal(q!.questionKey, 'post_battle_feedback_q_record_switch_range');
  assert.equal(q!.linkQuery, 'summary=1&turn=6');
  // 有实时分歧回合时无总结也优先分歧回合（早于连续换人片段）
  const qd = buildRecordFeedbackQuestion(battle as never, [1]);
  assert.ok(qd);
  assert.equal(qd!.turnStart, 1);
  assert.equal(qd!.questionKey, 'post_battle_feedback_q_record_turn_action');
});

test('问题挑选：AI 总结关键点 × 分歧优先（my_mistakes 回合）', () => {
  const battle = makeBattle([
    { turn: 4, actions: [{ side: 'my', kind: 'skill', text: '我方 换人' }] },
    { turn: 6, actions: [{ side: 'my', kind: 'switch', text: '我方 换上·恶魔红钻' }] },
  ]);
  const summary = {
    summary: { key_rounds: [{ turn: 4, reason: '击杀核心', evidence: [{ turn: 4 }] }] },
    rounds: [{ turn: 4, turning_point: true, outcome: '击杀', evidence: [{ turn: 4 }] }],
    insights: { my_mistakes: [{ text: 'R4 应该先换人防守', evidence: [{ turn: 4 }] }] },
  };
  const q = buildPostBattleFeedbackQuestion(battle as never, summary as never);
  assert.ok(q);
  assert.equal(q!.source, 'summary');
  assert.equal(q!.turnStart, 4);
  assert.equal(q!.questionKey, 'post_battle_feedback_q_summary_mistake');
  // 有实时分歧回合时优先分歧且提示差异
  const q2 = buildPostBattleFeedbackQuestion(battle as never, {
    ...summary,
    insights: { my_mistakes: [] },
  } as never, [4]);
  assert.ok(q2);
  assert.equal(q2!.questionKey, 'post_battle_feedback_q_summary_divergence_key');
});

test('提交文本包含来源/回合/问题/回答', () => {
  const q = {
    battleId: 'gb_1',
    source: 'summary' as const,
    turnStart: 4,
    turnEnd: 4,
    questionKey: 'k',
    questionParams: {},
    linkQuery: 'summary=1&turn=4',
  };
  const text = buildFeedbackSubmissionText(q, '当时怎么想的？', '想先骗技能');
  assert.match(text, /\[对局反馈\]/);
  assert.match(text, /AI 对局总结 · 第 4 回合/);
  assert.match(text, /问题：当时怎么想的？/);
  assert.match(text, /回答：想先骗技能/);
  assert.equal(loadPostBattleFeedbackState('missing').acceptCount, 0);
});

test('实时分歧回合提供者：读取过滤 + 复位/异常回退空', () => {
  setPostBattleDivergenceProvider(() => [5, 3, 0, -1, 3.5, 8]);
  assert.deepEqual(readPostBattleDivergenceTurns(), [5, 3, 8]);
  setPostBattleDivergenceProvider(() => {
    throw new Error('boom');
  });
  assert.deepEqual(readPostBattleDivergenceTurns(), []);
  setPostBattleDivergenceProvider(null);
  assert.deepEqual(readPostBattleDivergenceTurns(), []);
});
