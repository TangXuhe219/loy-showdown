/**
 * 首发分析纯内核单测（2026-10-19）。
 *
 * 覆盖：
 * - 历史首发/首回合动作提取：技能行 / 换人行（A → B：A=首发）、相似阵权重、无样本不猜；
 * - 敌方首发候选：历史 > 环境 > 名单顺序，单来源不混成假概率；
 * - 我方推荐：引擎预览桩的伤害/击杀回合/速度关系进入评分与文案；无预览不编造伤害；
 * - 敌方不可见降级。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/starter-analysis.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { extractStarterHistory, starterActionDistribution } from '../src/core/starterHistory.ts';
import { analyzeStarterLineup } from '../src/core/starterAnalysis.ts';
import type { StarterCombatant } from '../src/core/starterMatchup.ts';
import type { BattleRecord } from '../src/data/battleRecordStore.ts';

function recordFixture(opts: {
  enemy: string[];
  lead: string;
  action: { kind: 'skill' | 'switch'; name: string };
}): BattleRecord {
  const actionText =
    opts.action.kind === 'skill'
      ? `敌方 ${opts.lead} 使用了【${opts.action.name}】`
      : `敌方 ${opts.lead} → ${opts.action.name}（换人）`;
  return {
    id: `r-${opts.lead}-${opts.action.name}`,
    playerName: '我',
    opponentName: '对手',
    result: 'win',
    totalTurns: 1,
    endReason: 'all_pets_fainted',
    endedAt: 1,
    opponentTeamSnapshot: JSON.stringify({
      pets: opts.enemy.map((name) => ({ name })),
    }),
    turns: [
      {
        turn: 1,
        events: [actionText],
        structuredActions: [
          {
            side: 'enemy',
            kind: opts.action.kind,
            text: actionText,
          },
        ],
      },
    ],
  };
}

function skill(name: string, type: string, power: number, category = 'magical') {
  return { name, type, category, power, energyCost: 1 };
}

function pet(opts: {
  slot: number;
  name: string;
  speed: number;
  hp?: number;
  skills: ReturnType<typeof skill>[];
  speedMin?: number;
  speedMax?: number;
}): StarterCombatant {
  const hp = opts.hp ?? 100;
  const snap = {
    name: opts.name,
    types: ['water'],
    hp,
    attack: 50,
    magic_attack: 50,
    defense: 50,
    magic_defense: 50,
    speed: opts.speed,
    skills: opts.skills.map((s) => ({
      name: s.name,
      type: s.type,
      category: s.category,
      power: s.power,
      energy_cost: s.energyCost,
    })),
  };
  return {
    slot: opts.slot,
    name: opts.name,
    formName: '',
    types: ['water'],
    hp,
    attack: 50,
    magicAttack: 50,
    defense: 50,
    magicDefense: 50,
    speed: opts.speed,
    speedMin: opts.speedMin,
    speedMax: opts.speedMax,
    snap,
    skills: opts.skills,
    configSource: 'configured',
  };
}

test('历史首发：技能行归属首发，换人行 A=首发', () => {
  const enemy = ['甲', '乙', '丙', '丁', '戊', '己'];
  const records = [
    recordFixture({ enemy, lead: '甲', action: { kind: 'skill', name: '火球' } }),
    recordFixture({ enemy, lead: '甲', action: { kind: 'skill', name: '火球' } }),
    recordFixture({ enemy, lead: '乙', action: { kind: 'switch', name: '丙' } }),
  ];
  const history = extractStarterHistory(records, enemy);
  assert.equal(history.matchedGames, 3);
  assert.equal(history.exactGames, 3);
  const top = history.leadStats[0];
  assert.equal(top.name, '甲');
  assert.equal(top.games, 2);
  const dist = starterActionDistribution(history, '甲');
  assert.ok(dist);
  assert.equal(dist?.actions[0]?.name, '火球');
  assert.equal(dist?.actions[0]?.share, 1);
  const switchDist = starterActionDistribution(history, '乙');
  assert.equal(switchDist?.actions[0]?.kind, 'switch');
  assert.equal(switchDist?.actions[0]?.name, '丙');
});

test('历史首发：4 只重合计入相似阵，3 只不计；解析失败不猜', () => {
  const enemy = ['甲', '乙', '丙', '丁', '戊', '己'];
  const records = [
    recordFixture({ enemy: ['甲', '乙', '丙', '丁', '庚', '辛'], lead: '甲', action: { kind: 'skill', name: '火球' } }),
    recordFixture({ enemy: ['甲', '乙', '丙', '庚', '辛', '壬'], lead: '甲', action: { kind: 'skill', name: '火球' } }),
  ];
  const history = extractStarterHistory(records, enemy);
  // 第一条重合 4 只（计入相似阵，权重 0.4）；第二条只重合 3 只（不计）
  assert.equal(history.matchedGames, 1);
  assert.equal(history.nearGames, 0);
  assert.equal(history.leadStats[0]?.name, '甲');
  assert.equal(history.leadStats[0]?.games, 1);
});

test('跨阵容历史：新阵容遇老对手首发仍有先验（不要求 6 只重合）', () => {
  const enemy = ['甲', '乙', '丙', '丁', '戊', '己'];
  const history = extractStarterHistory(
    [
      recordFixture({ enemy: ['甲', '乙', '丙', '庚', '辛', '壬'], lead: '甲', action: { kind: 'skill', name: '火球' } }),
      recordFixture({ enemy: ['甲', '乙', '丙', '庚', '辛', '壬'], lead: '甲', action: { kind: 'skill', name: '火球' } }),
    ],
    enemy,
  );
  assert.equal(history.matchedGames, 0);
  assert.equal(history.globalGames, 2);
  assert.equal(history.globalLeadStats[0]?.name, '甲');
  assert.equal(history.actionStatsByLead['甲']?.[0]?.name, '火球');

  const result = analyzeStarterLineup({
    myPets: [pet({ slot: 0, name: '我方水', speed: 120, skills: [skill('水枪', 'water', 40)] })],
    enemyPets: [
      pet({ slot: 0, name: '甲', speed: 100, skills: [skill('火球', 'fire', 20)] }),
      pet({ slot: 1, name: '乙', speed: 90, skills: [skill('草击', 'grass', 20)] }),
    ],
    chart: {},
    history,
    environment: null,
  });
  assert.equal(result.enemyLeadCandidates[0]?.name, '甲');
  assert.equal(result.enemyLeadCandidates[0]?.source, 'global');
  assert.match(result.text, /跨阵容/);
});

test('首发候选：历史优先，环境作证据', () => {
  const my = [pet({ slot: 0, name: '我方水', speed: 120, skills: [skill('水枪', 'water', 40)] })];
  const e1 = pet({ slot: 0, name: '甲', speed: 100, skills: [skill('火球', 'fire', 20)] });
  const e2 = pet({ slot: 1, name: '乙', speed: 90, skills: [skill('草击', 'grass', 20)] });
  const history = extractStarterHistory(
    [
      recordFixture({ enemy: ['甲', '乙', '丙', '丁', '戊', '己'], lead: '甲', action: { kind: 'skill', name: '火球' } }),
      recordFixture({ enemy: ['甲', '乙', '丙', '丁', '戊', '己'], lead: '甲', action: { kind: 'skill', name: '火球' } }),
    ],
    ['甲', '乙', '丙', '丁', '戊', '己'],
  );
  const result = analyzeStarterLineup({
    myPets: my,
    enemyPets: [e1, e2],
    chart: {},
    history,
    environment: {
      petLeadRates: {
        乙: { lead: 500, usage: 1000, winRate: 0.5 },
        甲: { lead: 100, usage: 1000, winRate: 0.5 },
      },
      popularTeams: [],
    },
    environmentNote: '环境测试',
    previewDamage: (a, d) => {
      const skills = Array.isArray((a as { skills?: unknown[] }).skills)
        ? ((a as { skills: Array<{ name: string; power: number }> }).skills)
        : [];
      return skills.map((s) => ({ name: s.name, damage: s.power }));
    },
  });
  assert.equal(result.enemyLeadCandidates[0]?.name, '甲');
  assert.equal(result.enemyLeadCandidates[0]?.source, 'history');
  const text = result.text;
  assert.match(text, /敌方首发/);
  assert.match(text, /你的历史/);
  assert.match(text, /环境首发率/);
  assert.match(text, /建议首发/);
  assert.equal(result.recommendedSlot, 0);
});

test('无历史：环境首发率接管；连环境也没有则名单顺序兜底', () => {
  const my = [pet({ slot: 0, name: '我方水', speed: 120, skills: [skill('水枪', 'water', 40)] })];
  const e1 = pet({ slot: 0, name: '甲', speed: 100, skills: [skill('火球', 'fire', 20)] });
  const e2 = pet({ slot: 1, name: '乙', speed: 90, skills: [skill('草击', 'grass', 20)] });
  const emptyHistory = {
    matchedGames: 0,
    exactGames: 0,
    nearGames: 0,
    leadStats: [],
    actionStatsByLead: {},
    globalLeadStats: [],
    globalGames: 0,
  };
  const env = analyzeStarterLineup({
    myPets: my,
    enemyPets: [e1, e2],
    chart: {},
    history: emptyHistory,
    environment: {
      petLeadRates: {
        乙: { lead: 500, usage: 1000, winRate: 0.5 },
        甲: { lead: 100, usage: 1000, winRate: 0.5 },
      },
      popularTeams: [],
    },
  });
  assert.equal(env.enemyLeadCandidates[0]?.name, '乙');
  assert.equal(env.enemyLeadCandidates[0]?.source, 'environment');

  const protocol = analyzeStarterLineup({
    myPets: my,
    enemyPets: [e1, e2],
    chart: {},
    history: emptyHistory,
    environment: null,
  });
  assert.equal(protocol.enemyLeadCandidates[0]?.name, '甲');
  assert.equal(protocol.enemyLeadCandidates[0]?.source, 'protocol');
  assert.match(protocol.text, /名单顺序/);
});

test('我方推荐：伤害/速度/击杀回合进入文案；无预览不写伤害数字', () => {
  const my = [
    pet({ slot: 0, name: '快攻', speed: 150, skills: [skill('水枪', 'water', 50)] }),
    pet({ slot: 1, name: '慢坦', speed: 60, skills: [skill('水炮', 'water', 40)] }),
  ];
  const enemy = pet({ slot: 0, name: '甲', speed: 100, speedMin: 90, speedMax: 110, skills: [skill('火球', 'fire', 20)] });
  const stub = (a: { skills?: Array<{ name: string; power: number }> }) =>
    (a.skills ?? []).map((s) => ({ name: s.name, damage: s.power }));
  const withPreview = analyzeStarterLineup({
    myPets: my,
    enemyPets: [enemy],
    chart: {},
    history: {
      matchedGames: 1,
      exactGames: 1,
      nearGames: 0,
      leadStats: [{ name: '甲', weight: 1, games: 1 }],
      actionStatsByLead: { 甲: [{ kind: 'skill', name: '火球', count: 1 }] },
      globalLeadStats: [{ name: '甲', weight: 1, games: 1 }],
      globalGames: 1,
    },
    environment: null,
    previewDamage: (a) => stub(a as { skills?: Array<{ name: string; power: number }> }),
  });
  assert.equal(withPreview.recommendedSlot, 0);
  assert.match(withPreview.text, /稳先手/);
  assert.match(withPreview.text, /约打/);

  const withoutPreview = analyzeStarterLineup({
    myPets: my,
    enemyPets: [enemy],
    chart: {},
    history: {
      matchedGames: 0,
      exactGames: 0,
      nearGames: 0,
      leadStats: [],
      actionStatsByLead: {},
      globalLeadStats: [],
      globalGames: 0,
    },
    environment: null,
    previewDamage: null,
  });
  assert.doesNotMatch(withoutPreview.text, /约打/);
  assert.match(withoutPreview.text, /引擎预览未就绪/);
});

test('敌方不可见：只给我方方向，不编敌情', () => {
  const my = [pet({ slot: 0, name: '快攻', speed: 150, skills: [skill('水枪', 'water', 50)] })];
  const result = analyzeStarterLineup({
    myPets: my,
    enemyPets: [],
    chart: {},
    enemyHidden: true,
    history: {
      matchedGames: 0,
      exactGames: 0,
      nearGames: 0,
      leadStats: [],
      actionStatsByLead: {},
      globalLeadStats: [],
      globalGames: 0,
    },
    environment: null,
  });
  assert.match(result.text, /敌方阵容不可见/);
  assert.equal(result.enemyLeadCandidates.length, 0);
  assert.equal(result.recommendedSlot, 0);
});
