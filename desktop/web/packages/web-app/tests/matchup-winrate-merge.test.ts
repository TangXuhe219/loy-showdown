/**
 * 对位胜率「并入链最高阶」单测（2026-09-21 · 用户裁决）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/matchup-winrate-merge.test.ts
 *
 * 覆盖：
 * - 低阶物种记录并入链最高阶（计数相加 + 胜率按 win/(win+loss) 重算）
 * - 阈值后置（合并前各 2 场 ⇒ 合并后 4 场应展示；按合并前阈值会误删）
 * - 分支链（多终）不并，低阶名原样保留
 * - 主体侧查询名改写（查看低阶物种 → 查链最高阶）
 * - 拆分口径（在线 / 助手）合并行置空，不出现「率值相加」的错误值
 * - 排序（胜率降序 → 场次降序）与展示上限
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { MatchupEntry } from '../src/api/analytics.ts';
import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';
import {
  matchupChainFinalNameIndex,
  matchupQueryNameFor,
  mergeMatchupsToChainFinal,
} from '../src/core/matchupWinrate.ts';

// ---------- 构造辅助 ----------

const STATS = { hp: 100, attack: 100, magicAttack: 100, defense: 100, magicDefense: 100, speed: 100 };

function makeForm(overrides: Partial<PetFormEntry> = {}): PetFormEntry {
  return {
    formId: 1,
    pokedexNo: 1,
    formUid: null,
    traitUid: null,
    gameBaseConfId: null,
    petName: '测试精灵',
    formName: '',
    formType: 'default',
    primaryType: 'normal',
    secondaryType: null,
    baseStats: { ...STATS },
    spriteUrl: null,
    shinySpriteUrl: null,
    iconUrl: null,
    bwikiLink: null,
    description: null,
    hasShiny: false,
    obtainable: null,
    isPrimaryForm: true,
    evolutionStage: 1,
    evolvesFromId: null,
    evolutionChain: [],
    heightMin: null,
    heightMax: null,
    weightMin: null,
    weightMax: null,
    starValue: null,
    reviewPrice: null,
    trait: null,
    skills: [],
    hasBranchEvolution: false,
    leaderForms: [],
    leaderTraitName: null,
    ...overrides,
  };
}

function makeSpecies(id: number, chain: string, name: string, stage: number, formNames: string[] = ['']): PetFamily {
  const forms = formNames.map((fn, i) =>
    makeForm({ formId: id * 10 + i, pokedexNo: id, petName: name, formName: fn, evolutionStage: stage, isPrimaryForm: i === 0 }),
  );
  return {
    id,
    name,
    familyId: chain,
    mainForm: forms[0],
    forms,
    formCount: forms.length,
    statTotal: 0,
  };
}

/** 对位记录条目工厂 */
function entry(name: string, win: number, loss: number, total = win + loss, extra: Partial<MatchupEntry> = {}): MatchupEntry {
  return {
    opponent_name: name,
    win_count: win,
    loss_count: loss,
    total_matches: total,
    win_rate: win + loss > 0 ? win / (win + loss) : 0,
    ...extra,
  };
}

// ---------- 夹具 ----------

/** 单终链：甲一(st1) → 甲二(st2) → 甲三(st3)（甲一另有一个形态名「甲仔」） */
const chainA = [
  makeSpecies(20, 'family_A', '甲一', 1, ['', '甲仔']),
  makeSpecies(21, 'family_A', '甲二', 2),
  makeSpecies(22, 'family_A', '甲三', 3),
];
/** 分支链：丙一(st1) → 丙二(st3) / 丙三(st3) 并列最高阶 */
const chainB = [
  makeSpecies(30, 'family_B', '丙一', 1),
  makeSpecies(31, 'family_B', '丙二', 3),
  makeSpecies(32, 'family_B', '丙三', 3),
];
const CATALOG = [...chainA, ...chainB];

// ---------- 断言 ----------

test('低阶物种记录并入链最高阶：计数相加 + 胜率重算', () => {
  const merged = mergeMatchupsToChainFinal({
    entries: [entry('甲一', 2, 2), entry('甲三', 6, 2), entry('乙散', 2, 1)],
    catalog: CATALOG,
    minSamples: 3,
  });

  const a = merged.find((e) => e.opponent_name === '甲三');
  assert.ok(a, '应产出链最高阶名「甲三」一行');
  assert.equal(a.win_count, 8);
  assert.equal(a.loss_count, 4);
  assert.equal(a.total_matches, 12);
  assert.equal(a.win_rate, 8 / 12, '胜率按 win/(win+loss) 重算');

  const low = merged.find((e) => e.opponent_name === '甲一');
  assert.equal(low, undefined, '低阶名不应残留独立行');

  // 无链信息的名原样保留
  assert.ok(merged.some((e) => e.opponent_name === '乙散'));
});

test('阈值后置：合并前各 2 场 < minSamples，合并后 4 场应展示', () => {
  const merged = mergeMatchupsToChainFinal({
    entries: [entry('甲一', 1, 1), entry('甲三', 2, 0)],
    catalog: CATALOG,
    minSamples: 3,
  });
  const a = merged.find((e) => e.opponent_name === '甲三');
  assert.ok(a, '按合并后总场次判定（3 场阈值）应通过');
  assert.equal(a.total_matches, 4);

  const strict = mergeMatchupsToChainFinal({
    entries: [entry('甲一', 1, 0), entry('甲三', 1, 0)],
    catalog: CATALOG,
    minSamples: 3,
  });
  assert.equal(strict.length, 0, '合并后仅 2 场 < 3 ⇒ 过滤');
});

test('分支链（多终）不并：低阶名原样保留', () => {
  const merged = mergeMatchupsToChainFinal({
    entries: [entry('丙一', 3, 1), entry('丙二', 2, 2)],
    catalog: CATALOG,
    minSamples: 1,
  });
  assert.ok(merged.some((e) => e.opponent_name === '丙一'), '分支链低阶名不得被归并');
  assert.ok(merged.some((e) => e.opponent_name === '丙二'));
  assert.equal(matchupChainFinalNameIndex(CATALOG).get('丙一'), undefined);
});

test('主体侧查询名改写：查看低阶物种 → 查链最高阶', () => {
  assert.equal(matchupQueryNameFor(CATALOG, '甲一'), '甲三');
  assert.equal(matchupQueryNameFor(CATALOG, '甲二'), '甲三', '中间阶同样改写');
  assert.equal(matchupQueryNameFor(CATALOG, '甲三'), '甲三', '已是最高阶 → 原样');
  assert.equal(matchupQueryNameFor(CATALOG, '丙一'), '丙一', '分支链不改写');
  assert.equal(matchupQueryNameFor(CATALOG, '无链精灵'), '无链精灵');
});

test('拆分口径合并行置空（率值不可相加）', () => {
  const merged = mergeMatchupsToChainFinal({
    entries: [
      entry('甲一', 1, 1, 2, { online_win_rate: 0.8, uploaded_win_rate: 0.2, uploaded_match_count: 5 }),
      entry('甲三', 2, 2, 4, { online_win_rate: 0.1, uploaded_win_rate: 0.9, uploaded_match_count: 7 }),
    ],
    catalog: CATALOG,
    minSamples: 1,
  });
  const a = merged.find((e) => e.opponent_name === '甲三');
  assert.ok(a);
  assert.equal(a.online_win_rate, null, '合并行在线口径置空（不叠加率值）');
  assert.equal(a.uploaded_win_rate, null, '合并行助手口径置空');
  assert.equal(a.uploaded_match_count, undefined);

  // 未合并行保留原值
  const single = mergeMatchupsToChainFinal({
    entries: [entry('乙散', 1, 1, 2, { online_win_rate: 0.5 })],
    catalog: CATALOG,
    minSamples: 1,
  });
  assert.equal(single[0].online_win_rate, 0.5);
});

test('排序（胜率降序 → 场次降序）与展示上限', () => {
  const merged = mergeMatchupsToChainFinal({
    entries: [entry('甲三', 1, 3), entry('乙低', 5, 1), entry('乙高', 5, 1, 20), entry('丙二', 4, 1)],
    catalog: CATALOG,
    minSamples: 1,
    limit: 2,
  });
  assert.equal(merged.length, 2, 'limit 生效');
  assert.ok(merged[0].win_rate >= merged[1].win_rate);
  // 同胜率时按场次降序
  const tie = mergeMatchupsToChainFinal({
    entries: [entry('乙低', 5, 1, 6), entry('乙高', 5, 1, 20)],
    catalog: CATALOG,
    minSamples: 1,
  });
  assert.equal(tie[0].opponent_name, '乙高');
});
