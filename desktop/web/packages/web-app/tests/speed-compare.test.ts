/**
 * 速度对比内核单测（2026-09-13）。
 *
 * 运行（Node 24 原生 TS 类型擦除，零依赖；--import 钩子补「无扩展名 / 工作区别名 / import.meta.env」）：
 *   node --import ./tests/ts-resolve-hook.mjs --test tests/speed-compare.test.ts
 *
 * 覆盖（对齐 speedCompareCore 全部导出）：
 * - computeConfiguredSpeed：三档性格（加速/中性/减速）× 个体 0/7/8/9/10，独立公式反推校验。
 * - locateOnSpeedLine：更快段 / 同速段 / 更慢段计数、名次、百分比、邻接顺序（近→远）、两端边界。
 * - compareSpeedSides / resolveSpeedSide：a 快 / b 快 / 同速 tie 与 diff。
 * - 速度加成：parseSpeedBonusValue / isValidSpeedBonusValue / stepSpeedBonus / applySpeedBonus
 *   （固定值与百分比叠加口径、范围夹取、非法输入判定）。
 * - searchPetForms：家族名 / 精灵名 / 形态名命中、空串返回空、limit 上限、零种族值防御。
 * - buildSpeedReference：速度降序、形态去重、满速基准 = 加速+速度个体 10、不含搜索词约束。
 * - collectFormMatches：搜索命中 + 去重 + MATCH_LIMIT(24) 上限。
 * - locateMarkerSlot：配置速度的标记行落位（同速排首位 / 区间之间 / 快于全部 / 慢于全部 / 全空返回 null）。
 * - invertSpeedTiers + locateMarkerSlot(inverted)：颠倒速度视图的镜像序与镜像落位（2026-11-05）。
 */
import { test } from 'node:test';
import { __setCachedWasmModuleForTests } from '../src/wasm/loader';
import assert from 'node:assert/strict';

import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';
import { buildSpeedRanking, invertSpeedTiers, type SpeedGroup, type SpeedTier, type SpeedTierLevel } from '../src/data/speedRanking.ts';
import {
  DEFAULT_SPEED_BONUS,
  SPEED_BONUS_MAX,
  SPEED_BONUS_MIN,
  applySpeedBonus,
  buildSpeedReference,
  collectFormMatches,
  compareSpeedSides,
  computeConfiguredSpeed,
  isValidSpeedBonusValue,
  locateMarkerSlot,
  locateOnSpeedLine,
  parseSpeedBonusValue,
  resolveSpeedSide,
  searchPetForms,
  stepSpeedBonus,
  type SpeedBonus,
  type SpeedNatureLevel,
  type SpeedReferencePoint,
} from '../src/core/speedCompareCore.ts';

// ---------- 构造辅助 ----------

/** 默认种族值（速度 100，六项均 > 0 以通过数据层防御过滤） */
const DEFAULT_STATS = { hp: 80, attack: 80, magicAttack: 80, defense: 80, magicDefense: 80, speed: 100 };

/** 形态工厂（仅填必要字段，其余占位；测试关注速度链路） */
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
    baseStats: { ...DEFAULT_STATS },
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

/** 家族工厂 */
function makeFamily(id: number, name: string, forms: PetFormEntry[]): PetFamily {
  return {
    id,
    name,
    familyId: `family_${id}`,
    mainForm: forms[0],
    forms,
    formCount: forms.length,
    statTotal: forms.reduce(
      (sum, f) =>
        sum +
        f.baseStats.hp +
        f.baseStats.attack +
        f.baseStats.magicAttack +
        f.baseStats.defense +
        f.baseStats.magicDefense +
        f.baseStats.speed,
      0,
    ),
  };
}

/** 参照轴工厂（速度值手工给定，用于精确定位断言） */
function makeRef(speeds: number[]): SpeedReferencePoint[] {
  return speeds.map((fullSpeed, i) => {
    const form = makeForm({ formId: 100 + i, pokedexNo: 100 + i });
    return { family: makeFamily(i + 1, `参照${i + 1}`, [form]), form, fullSpeed };
  });
}

/** 对比侧工厂（bonus 默认无加成；测试关注速度链路） */
function makeSide(
  family: PetFamily,
  form: PetFormEntry,
  natureLevel: SpeedNatureLevel,
  ivUserView: number,
  bonus: SpeedBonus = DEFAULT_SPEED_BONUS,
) {
  return { family, form, natureLevel, ivUserView, bonus };
}

/**
 * 独立反推「配置速度」的期望值（与实现公式同源但独立书写，避免自证）：
 * round(round(1.1 * base + iv * 0.55 + 10) * (1 + nature)) + 50；个体 = 用户视角 × 6。
 */
function expectSpeed(baseSpeed: number, nature: SpeedNatureLevel, ivUserView: number): number {
  const natureFactor = nature === 'up' ? 0.2 : nature === 'down' ? -0.1 : 0;
  const before = Math.round(1.1 * baseSpeed + ivUserView * 6 * 0.55 + 10);
  return Math.round(before * (1 + natureFactor)) + 50;
}

// ================= computeConfiguredSpeed =================

test('computeConfiguredSpeed：三档性格 × 0/7/8/9/10 个体均与独立公式一致', () => {
  for (const nature of ['up', 'neutral', 'down'] as SpeedNatureLevel[]) {
    for (const iv of [0, 7, 8, 9, 10]) {
      const actual = computeConfiguredSpeed({ ...DEFAULT_STATS }, nature, iv);
      assert.equal(actual, expectSpeed(DEFAULT_STATS.speed, nature, iv), `nature=${nature} iv=${iv}`);
    }
  }
});

test('computeConfiguredSpeed：同基础值下 加速 > 中性 > 减速，满个体 > 低个体（含未加个体 0）', () => {
  const up = computeConfiguredSpeed({ ...DEFAULT_STATS }, 'up', 10);
  const neutral = computeConfiguredSpeed({ ...DEFAULT_STATS }, 'neutral', 10);
  const down = computeConfiguredSpeed({ ...DEFAULT_STATS }, 'down', 10);
  assert.ok(up > neutral && neutral > down, `${up} > ${neutral} > ${down}`);
  assert.ok(computeConfiguredSpeed({ ...DEFAULT_STATS }, 'up', 10) > computeConfiguredSpeed({ ...DEFAULT_STATS }, 'up', 7));
  // 未加个体（0）：低于加了 7 点个体的情形（口径：0 → 内部 0）
  assert.ok(computeConfiguredSpeed({ ...DEFAULT_STATS }, 'up', 7) > computeConfiguredSpeed({ ...DEFAULT_STATS }, 'up', 0));
});

test('computeConfiguredSpeed：满速基准（加速 + 个体 10）速度为 100 时 = 234（与速度线排行口径同源）', () => {
  // round(1.1*100 + 60*0.55 + 10) = 153 → round(153*1.2) = 184 → +50 = 234
  assert.equal(computeConfiguredSpeed({ ...DEFAULT_STATS }, 'up', 10), 234);
});

// ================= locateOnSpeedLine =================

test('locateOnSpeedLine：位于轴中部时，更快/同速/更慢段计数与名次正确', () => {
  const ref = makeRef([200, 180, 160, 140, 120]);
  const loc = locateOnSpeedLine(ref, 160);
  assert.equal(loc.total, 5);
  assert.equal(loc.outspeededByCount, 2); // 200 / 180 快于我方
  assert.equal(loc.sameSpeedCount, 1); // 自身同速段
  assert.equal(loc.outspeedCount, 2); // 140 / 120 慢于我方
  assert.equal(loc.rank, 3);
  assert.equal(loc.percentile, 40); // round(2/5*100)
  assert.equal(loc.scaleMin, 116); // lo 120 - pad 4
  assert.equal(loc.scaleMax, 204); // hi 200 + pad 4
});

test('locateOnSpeedLine：邻接名单为「近 → 远」顺序（更快段反转）', () => {
  const ref = makeRef([200, 180, 160, 140, 120]);
  const loc = locateOnSpeedLine(ref, 160);
  // 更快的近邻：180（最近）→ 200（最远）
  assert.deepEqual(loc.justFaster.map((p) => p.fullSpeed), [180, 200]);
  // 更慢的近邻：140（最近）→ 120（更慢）
  assert.deepEqual(loc.justSlower.map((p) => p.fullSpeed), [140, 120]);
});

test('locateOnSpeedLine：快于全轴 → 名次 1 / 百分比 100 / 更快名单为空', () => {
  const ref = makeRef([200, 180, 160, 140, 120]);
  const loc = locateOnSpeedLine(ref, 300);
  assert.equal(loc.outspeededByCount, 0);
  assert.equal(loc.outspeedCount, 5);
  assert.equal(loc.rank, 1);
  assert.equal(loc.percentile, 100);
  assert.equal(loc.justFaster.length, 0);
  assert.deepEqual(loc.justSlower.map((p) => p.fullSpeed), [200, 180, 160, 140, 120]);
  assert.ok(loc.scaleMax > 300, '标尺上界应包含被定位速度本身');
});

test('locateOnSpeedLine：慢于全轴 → 名次 total+1 / 百分比 0 / 更慢名单为空', () => {
  const ref = makeRef([200, 180, 160, 140, 120]);
  const loc = locateOnSpeedLine(ref, 100);
  assert.equal(loc.outspeededByCount, 5);
  assert.equal(loc.outspeedCount, 0);
  assert.equal(loc.rank, 6);
  assert.equal(loc.percentile, 0);
  assert.equal(loc.justSlower.length, 0);
  // 更快段近 → 远：120 → 200
  assert.deepEqual(loc.justFaster.map((p) => p.fullSpeed), [120, 140, 160, 180, 200]);
  assert.ok(loc.scaleMin < 100);
});

test('locateOnSpeedLine：同速段有多个形态时并列首名，同速计入相同名次', () => {
  const ref = makeRef([200, 160, 160, 160, 100]);
  const loc = locateOnSpeedLine(ref, 160);
  assert.equal(loc.outspeededByCount, 1);
  assert.equal(loc.sameSpeedCount, 3);
  assert.equal(loc.outspeedCount, 1);
  assert.equal(loc.rank, 2);
  assert.equal(loc.percentile, 20);
  assert.deepEqual(loc.justFaster.map((p) => p.fullSpeed), [200]);
  assert.deepEqual(loc.justSlower.map((p) => p.fullSpeed), [100]);
});

test('locateOnSpeedLine：同速参照轴也不会塌缩为零宽标尺（pad 兜底 ≥ 1）', () => {
  const ref = makeRef([150, 150, 150]);
  const loc = locateOnSpeedLine(ref, 150);
  assert.equal(loc.sameSpeedCount, 3);
  assert.equal(loc.outspeedCount, 0);
  assert.equal(loc.outspeededByCount, 0);
  assert.equal(loc.rank, 1);
  assert.ok(loc.scaleMax > loc.scaleMin, '标尺仍有宽度');
});

test('locateOnSpeedLine：空参照轴不崩溃（total 0）', () => {
  const loc = locateOnSpeedLine([], 150);
  assert.equal(loc.total, 0);
  assert.equal(loc.rank, 1);
  assert.equal(loc.percentile, 0);
  assert.equal(loc.justFaster.length, 0);
  assert.equal(loc.justSlower.length, 0);
});

// ================= compareSpeedSides / resolveSpeedSide =================

test('compareSpeedSides：A 更快 → faster=a，diff 为速度差', () => {
  const a = makeSide(makeFamily(1, '甲', [makeForm({ formId: 1 })]), makeForm({ formId: 1 }), 'up', 10);
  const b = makeSide(makeFamily(2, '乙', [makeForm({ formId: 2 })]), makeForm({ formId: 2 }), 'neutral', 10);
  const result = compareSpeedSides(a, b);
  assert.equal(result.faster, 'a');
  assert.equal(result.a.speed, expectSpeed(100, 'up', 10));
  assert.equal(result.b.speed, expectSpeed(100, 'neutral', 10));
  assert.equal(result.diff, result.a.speed - result.b.speed);
});

test('compareSpeedSides：B 更快（同基础值下 A 减速 B 加速）→ faster=b', () => {
  const form = makeForm({ formId: 3 });
  const family = makeFamily(3, '丙', [form]);
  const result = compareSpeedSides(
    makeSide(family, form, 'down', 7),
    makeSide(family, form, 'up', 10),
  );
  assert.equal(result.faster, 'b');
  assert.equal(result.diff, result.b.speed - result.a.speed);
});

test('compareSpeedSides：完全同配置 → faster=tie，diff=0', () => {
  const form = makeForm({ formId: 4 });
  const family = makeFamily(4, '丁', [form]);
  const side = makeSide(family, form, 'neutral', 9);
  const result = compareSpeedSides(side, { ...side });
  assert.equal(result.faster, 'tie');
  assert.equal(result.diff, 0);
});

test('resolveSpeedSide：解出的 speed 与 computeConfiguredSpeed 同源', () => {
  const form = makeForm({ formId: 5 });
  const side = resolveSpeedSide(makeSide(makeFamily(5, '戊', [form]), form, 'up', 8));
  assert.equal(side.speed, computeConfiguredSpeed(form.baseStats, 'up', 8));
  assert.equal(side.form.formId, 5);
});

// ================= 速度加成 =================

test('parseSpeedBonusValue：合法整数（含正负号 / % 后缀）解析为数值', () => {
  assert.equal(parseSpeedBonusValue('10'), 10);
  assert.equal(parseSpeedBonusValue('+10'), 10);
  assert.equal(parseSpeedBonusValue('-30'), -30);
  assert.equal(parseSpeedBonusValue('10%'), 10);
  assert.equal(parseSpeedBonusValue(' 20 '), 20);
  assert.equal(parseSpeedBonusValue('0'), 0);
});

test('parseSpeedBonusValue：空串 / 非数字 / 小数 / 超范围 → null（UI 据此给轻提示）', () => {
  assert.equal(parseSpeedBonusValue(''), null);
  assert.equal(parseSpeedBonusValue('-'), null);
  assert.equal(parseSpeedBonusValue('abc'), null);
  assert.equal(parseSpeedBonusValue('1.5'), null);
  assert.equal(parseSpeedBonusValue('10%%'), null);
  assert.equal(parseSpeedBonusValue(String(SPEED_BONUS_MAX + 1)), null);
  assert.equal(parseSpeedBonusValue(String(SPEED_BONUS_MIN - 1)), null);
});

test('isValidSpeedBonusValue：范围边界 -999 / 999 合法，越界与小数非法', () => {
  assert.equal(isValidSpeedBonusValue(SPEED_BONUS_MIN), true);
  assert.equal(isValidSpeedBonusValue(SPEED_BONUS_MAX), true);
  assert.equal(isValidSpeedBonusValue(SPEED_BONUS_MIN - 1), false);
  assert.equal(isValidSpeedBonusValue(SPEED_BONUS_MAX + 1), false);
  assert.equal(isValidSpeedBonusValue(1.5), false);
});

test('stepSpeedBonus：每次步进一个单位（10），并在合法范围两端夹取', () => {
  assert.equal(stepSpeedBonus(0, 10), 10);
  assert.equal(stepSpeedBonus(0, -10), -10);
  assert.equal(stepSpeedBonus(SPEED_BONUS_MAX, 10), SPEED_BONUS_MAX);
  assert.equal(stepSpeedBonus(SPEED_BONUS_MIN, -10), SPEED_BONUS_MIN);
});

test('applySpeedBonus：固定值直接相加；百分比以「加完固定值后的速度」为基准四舍五入', () => {
  // flat：base + flat
  assert.equal(applySpeedBonus(200, { flat: 10, percent: 0 }), 210);
  assert.equal(applySpeedBonus(200, { flat: -50, percent: 0 }), 150);
  assert.equal(applySpeedBonus(200, DEFAULT_SPEED_BONUS), 200);
  // percent：round((base + flat) × (1 + percent/100))
  assert.equal(applySpeedBonus(200, { flat: 0, percent: 10 }), 220);
  assert.equal(applySpeedBonus(200, { flat: 0, percent: -10 }), 180);
  assert.equal(applySpeedBonus(205, { flat: 0, percent: 10 }), 226); // 225.5 → 226
});

test('applySpeedBonus：固定值与百分比同时生效（先固定值、后百分比）', () => {
  // (200 + 20) × 1.1 = 242
  assert.equal(applySpeedBonus(200, { flat: 20, percent: 10 }), 242);
  // (200 - 20) × 0.9 = 162
  assert.equal(applySpeedBonus(200, { flat: -20, percent: -10 }), 162);
  // 百分比基准 = 加完固定值后的速度：(200 + 10) × 1.1 = 231（若误以配置速度 200 为基准则为 230）
  assert.equal(applySpeedBonus(200, { flat: 10, percent: 10 }), 231);
});

test('resolveSpeedSide：最终速度 = 配置速度（性格 + 个体）先算，再先固定值后百分比', () => {
  const form = makeForm({ formId: 6 });
  const configured = computeConfiguredSpeed(form.baseStats, 'up', 10);
  const flat = resolveSpeedSide(makeSide(makeFamily(6, '己', [form]), form, 'up', 10, { flat: 30, percent: 0 }));
  assert.equal(flat.speed, configured + 30);
  const percent = resolveSpeedSide(makeSide(makeFamily(6, '己', [form]), form, 'up', 10, { flat: 0, percent: 10 }));
  assert.equal(percent.speed, Math.round(configured * 1.1));
  const both = resolveSpeedSide(makeSide(makeFamily(6, '己', [form]), form, 'up', 10, { flat: 20, percent: 10 }));
  assert.equal(both.speed, Math.round((configured + 20) * 1.1));
});

// ================= searchPetForms =================

test('searchPetForms：家族名 / 精灵名 / 形态名均可命中', () => {
  const families = [
    makeFamily(1, '雷鸣族', [makeForm({ formId: 11, petName: '雷鸣兽' })]),
    makeFamily(2, '水族', [makeForm({ formId: 12, petName: '水滴', formName: '水系形态' })]),
  ];
  assert.equal(searchPetForms(families, '雷鸣').length, 1);
  assert.equal(searchPetForms(families, '水滴')[0].form.formId, 12);
  assert.equal(searchPetForms(families, '水系')[0].form.formId, 12);
});

test('searchPetForms：空串 / 纯空白返回空数组', () => {
  const families = [makeFamily(1, '雷鸣族', [makeForm({ formId: 11, petName: '雷鸣兽' })])];
  assert.equal(searchPetForms(families, '').length, 0);
  assert.equal(searchPetForms(families, '   ').length, 0);
});

test('searchPetForms：无命中返回空数组', () => {
  const families = [makeFamily(1, '雷鸣族', [makeForm({ formId: 11, petName: '雷鸣兽' })])];
  assert.equal(searchPetForms(families, '不存在的东西').length, 0);
});

test('searchPetForms：limit 生效（默认 12，可显式收窄）', () => {
  const forms = Array.from({ length: 30 }, (_, i) => makeForm({ formId: 200 + i, pokedexNo: 200 + i, petName: '测试精灵' }));
  const families = [makeFamily(9, '量产族', forms)];
  assert.equal(searchPetForms(families, '测试', 5).length, 5);
  assert.equal(searchPetForms(families, '测试').length, 12); // 默认上限
});

test('searchPetForms：零种族值形态被防御性跳过', () => {
  const families = [
    makeFamily(1, '异常族', [makeForm({ formId: 31, petName: '异常精灵', baseStats: { ...DEFAULT_STATS, hp: 0 } })]),
  ];
  assert.equal(searchPetForms(families, '异常').length, 0);
});

// ================= buildSpeedReference =================

test('buildSpeedReference：速度严格降序，且满速基准 = 加速 + 速度个体 10', () => {
  const families = [
    makeFamily(1, '中速族', [makeForm({ formId: 41, baseStats: { ...DEFAULT_STATS, speed: 100 } })]),
    makeFamily(2, '高速族', [makeForm({ formId: 42, baseStats: { ...DEFAULT_STATS, speed: 140 } })]),
    makeFamily(3, '低速族', [makeForm({ formId: 43, baseStats: { ...DEFAULT_STATS, speed: 60 } })]),
  ];
  const ref = buildSpeedReference(families, { feature: 'any' });
  assert.deepEqual(ref.map((p) => p.fullSpeed), [expectSpeed(140, 'up', 10), expectSpeed(100, 'up', 10), expectSpeed(60, 'up', 10)]);
  for (let i = 1; i < ref.length; i++) {
    assert.ok(ref[i - 1].fullSpeed >= ref[i].fullSpeed, '参照轴必须降序（locateOnSpeedLine 前提）');
  }
});

// WASM 未就绪的 node 环境：注入合成两档桩（引擎 trait_speed_preview 表自 #659 起预警为
// 单档 +50/层（可叠加）；此处保留两档形状仅为覆盖「多档展开/去重逻辑」，不代表引擎表当前值）
__setCachedWasmModuleForTests('damage-core', {
  trait_speed_bonus_preview: (name: string) =>
    name === '预警'
      ? JSON.stringify([
          { trait_name: '预警', kind: 'flat', stacks: 1, description: '特性+50', flat_value: 50 },
          { trait_name: '预警', kind: 'flat', stacks: 2, description: '特性+50×2', flat_value: 50 },
        ])
      : '[]',
});

test('buildSpeedReference：特性加成模式下同一形态只出一行（按 formId 去重）', () => {
  const form = makeForm({
    formId: 51,
    trait: { id: 1, name: '预警', description: '', iconId: null, effects: [], isEffectContainer: false },
  });
  const families = [makeFamily(1, '预警族', [form])];
  const ref = buildSpeedReference(families, { feature: 'any', traitBonus: true });
  assert.equal(ref.length, 1, '参照轴只关心形态本身，不按加成场景展开');
  // 对照：速度线排行在特性加成模式下会展开为 2 条（1 层 / 2 层）
  const tiers = buildSpeedRanking(families, { feature: 'any', traitBonus: true });
  const entryCount = tiers.reduce((sum, t) => sum + t.groups.reduce((s, g) => s + g.entries.length, 0), 0);
  assert.equal(entryCount, 2);
});

test('buildSpeedReference：刻意不含搜索关键字（全量形态始终在轴内）', () => {
  const families = [
    makeFamily(1, '雷鸣族', [makeForm({ formId: 61, petName: '雷鸣兽' })]),
    makeFamily(2, '水族', [makeForm({ formId: 62, petName: '水滴' })]),
  ];
  const ref = buildSpeedReference(families, { feature: 'any' });
  assert.equal(ref.length, 2, '参照轴不受搜索词约束（被搜索精灵是被定位对象）');
  // 对照：搜索命中只返回命中的形态
  assert.equal(collectFormMatches(families, '雷鸣', { feature: 'any' }).length, 1);
});

// ================= collectFormMatches =================

test('collectFormMatches：空搜索词返回空数组', () => {
  const families = [makeFamily(1, '雷鸣族', [makeForm({ formId: 71, petName: '雷鸣兽' })])];
  assert.equal(collectFormMatches(families, '', { feature: 'any' }).length, 0);
  assert.equal(collectFormMatches(families, '  ', { feature: 'any' }).length, 0);
});

test('collectFormMatches：返回搜中的形态，且同一形态不重复（特性加成模式去重）', () => {
  const form = makeForm({
    formId: 81,
    petName: '警戒兽',
    trait: { id: 1, name: '预警', description: '', iconId: null, effects: [], isEffectContainer: false },
  });
  const families = [makeFamily(1, '警戒族', [form])];
  const matches = collectFormMatches(families, '警戒', { feature: 'any', traitBonus: true });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].form.formId, 81);
});

test('collectFormMatches：宽泛搜索词受 MATCH_LIMIT(24) 上限约束', () => {
  const forms = Array.from({ length: 30 }, (_, i) => makeForm({ formId: 300 + i, pokedexNo: 300 + i, petName: '测试精灵' }));
  const families = [makeFamily(9, '量产族', forms)];
  const matches = collectFormMatches(families, '测试', { feature: 'any' });
  assert.equal(matches.length, 24);
  // 去重校验：formId 唯一
  assert.equal(new Set(matches.map((m) => m.form.formId)).size, 24);
});

test('collectFormMatches：属性筛选生效（仅返回命中属性的形态）', () => {
  const families = [
    makeFamily(1, '火族', [makeForm({ formId: 91, petName: '测试火', primaryType: 'fire' })]),
    makeFamily(2, '水族', [makeForm({ formId: 92, petName: '测试水', primaryType: 'water' })]),
  ];
  const matches = collectFormMatches(families, '测试', { feature: 'any', type: 'water' });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].form.formId, 92);
});

// ================= locateMarkerSlot =================

/** 分组工厂（速度手工给定；条目只用于满足结构，落位判定只看 group.speed） */
function makeGroup(speed: number): SpeedGroup {
  const form = makeForm({ formId: speed, pokedexNo: speed });
  return {
    speed,
    entries: [
      { family: makeFamily(1, `族${speed}`, [form]), form, bonus: null, speed, baseSpeed: speed, markClearTypes: new Set() },
    ],
  };
}

/** 区间工厂（speeds 降序给出；空数组 = 空区间，用于验证空区间被跳过） */
function makeTier(level: SpeedTierLevel, speeds: number[]): SpeedTier {
  const groups = speeds.map(makeGroup);
  return {
    level,
    label: level,
    groups,
    minSpeed: groups.length > 0 ? groups[groups.length - 1].speed : 0,
    maxSpeed: groups.length > 0 ? groups[0].speed : 0,
    formCount: groups.length,
  };
}

test('locateMarkerSlot：配置速度恰等于某分组速度 → 插在该分组之前（同速排该速段首位）', () => {
  const tiers = [makeTier('high', [300, 290]), makeTier('midHigh', [270, 260])];
  assert.deepEqual(locateMarkerSlot(tiers, 290), { tierIndex: 0, groupIndex: 1 });
  assert.deepEqual(locateMarkerSlot(tiers, 270), { tierIndex: 1, groupIndex: 0 });
});

test('locateMarkerSlot：速度落在两分组之间 → 插在首个不快于它的分组之前', () => {
  const tiers = [makeTier('high', [300, 280]), makeTier('midHigh', [250, 240])];
  // 270 < 280 且 270 > 250 → 落在中高速区间首位
  assert.deepEqual(locateMarkerSlot(tiers, 270), { tierIndex: 1, groupIndex: 0 });
});

test('locateMarkerSlot：快于全部分组 → 落在首个区间首位（我方最快）', () => {
  const tiers = [makeTier('high', [300, 290]), makeTier('low', [200])];
  assert.deepEqual(locateMarkerSlot(tiers, 999), { tierIndex: 0, groupIndex: 0 });
});

test('locateMarkerSlot：慢于全部分组 → 追加到最后一个非空区间末尾（跳过空区间）', () => {
  const tiers = [makeTier('high', [300]), makeTier('low', [200, 190]), makeTier('midLow', [])];
  assert.deepEqual(locateMarkerSlot(tiers, 1), { tierIndex: 1, groupIndex: 2 });
});

test('locateMarkerSlot：区间全空（无任何分组）→ 返回 null（页面不渲染标记）', () => {
  assert.equal(locateMarkerSlot([], 250), null);
  assert.equal(locateMarkerSlot([makeTier('high', []), makeTier('low', [])], 250), null);
});

// ================= 颠倒速度视图（2026-11-05） =================

test('invertSpeedTiers：档位与同档分组整体镜像（低速在前），条目/速度范围/原数组不变', () => {
  const tiers = [makeTier('high', [300, 290]), makeTier('mid', [250]), makeTier('low', [200, 190])];
  const inverted = invertSpeedTiers(tiers);
  assert.deepEqual(inverted.map((t) => t.level), ['low', 'mid', 'high']);
  assert.deepEqual(inverted[0].groups.map((g) => g.speed), [190, 200]);
  assert.deepEqual(inverted[2].groups.map((g) => g.speed), [290, 300]);
  // 档位自身速度范围不随展示顺序改变（色阶条上的区间值仍指向同一批形态）
  assert.equal(inverted[0].minSpeed, 190);
  assert.equal(inverted[0].maxSpeed, 200);
  // 纯函数：不修改入参（页面原地翻转会导致满速参照轴 / 定位口径串味）
  assert.deepEqual(tiers.map((t) => t.level), ['high', 'mid', 'low']);
  assert.deepEqual(tiers[2].groups.map((g) => g.speed), [200, 190]);
});

test('locateMarkerSlot（颠倒视图）：比较方向镜像 —— 最慢落首档首位、最快落末档末尾', () => {
  const inverted = invertSpeedTiers([makeTier('high', [300, 290]), makeTier('low', [200, 190])]);
  // 比全部都慢 → 升序列表开头（低速档首位）
  assert.deepEqual(locateMarkerSlot(inverted, 1, true), { tierIndex: 0, groupIndex: 0 });
  // 比全部都快 → 升序列表末尾（高速档末尾）
  assert.deepEqual(locateMarkerSlot(inverted, 999, true), { tierIndex: 1, groupIndex: 2 });
  // 中间值：插在首个「不慢于它」的分组之前（190 之后、200 之前）
  assert.deepEqual(locateMarkerSlot(inverted, 195, true), { tierIndex: 0, groupIndex: 1 });
});
