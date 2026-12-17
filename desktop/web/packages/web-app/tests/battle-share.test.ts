/**
 * 分享卡纯逻辑单测（ADR-493 D4）
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-share.test.ts
 *
 * 覆盖：
 * - 亮点来源：无 review / review.share 为空 → 确定性回退；有校验通过的 review.share → AI 来源；
 * - 文件名格式；
 * - 确定性回退只用 digest 事实（带合法回合证据）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { BattleRecord } from '../src/data/battleRecordStore.ts';
import type { ReplayFrame } from '../src/data/replayStore.ts';
import { buildBattleDigest } from '../src/core/battleDigest.ts';
import type { BattleReview } from '../src/core/battleReview.ts';
import { battleShareHighlightsOf, battleShareImageFileName } from '../src/components/share/battleShareCanvas.ts';

function makeDigest() {
  const snap = (names: string[]) => JSON.stringify({ pets: names.map((name) => ({ name })) });
  const battle: BattleRecord = {
    id: 'gb_1',
    playerName: '',
    opponentName: '',
    result: 'win',
    totalTurns: 1,
    endReason: 'all_pets_fainted',
    endedAt: Date.UTC(2026, 11, 16),
    turns: [
      {
        turn: 1,
        events: [],
        structuredActions: [
          { side: 'enemy', kind: 'damage', text: '敌方 龙息帕尔 受到 535 点伤害', damage: 535, hpAfter: 0 },
        ],
      },
    ],
    myTeamSnapshot: snap(['恶魔红钻']),
    opponentTeamSnapshot: snap(['龙息帕尔']),
    matchType: 'assistant_sim',
  };
  const frames: ReplayFrame[] = [
    {
      turn: 1,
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

function reviewWithShare(bullets: Array<{ text: string; evidence: Array<{ turn: number; action_index?: number }> }>) {
  return {
    schema: 'battle_review/v1',
    share: { headline: '翻盘', bullets, mvp_name: null },
  } as unknown as BattleReview;
}

test('亮点来源：无 review → 确定性回退且带证据；有有效 review.share → AI 来源', () => {
  const digest = makeDigest();
  const det = battleShareHighlightsOf(digest, null);
  assert.equal(det.source, 'deterministic');
  assert.ok(det.bullets.length >= 1);
  assert.equal(det.bullets[0].evidence[0].turn, 1);

  const emptyShare = battleShareHighlightsOf(digest, reviewWithShare([]));
  assert.equal(emptyShare.source, 'deterministic', 'review.share 无 bullet 时回退');

  const ai = battleShareHighlightsOf(
    digest,
    reviewWithShare([{ text: 'R1 535 击杀龙息帕尔', evidence: [{ turn: 1, action_index: 0 }] }]),
  );
  assert.equal(ai.source, 'ai');
  assert.equal(ai.headline, '翻盘');
  assert.equal(ai.bullets[0].text, 'R1 535 击杀龙息帕尔');
});

test('分享图文件名格式', () => {
  const name = battleShareImageFileName(new Date(2026, 11, 16, 9, 8, 7));
  assert.equal(name, 'loyshowdown_battle_20261216_090807.png');
});
