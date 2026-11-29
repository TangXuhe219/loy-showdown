/**
 * ADR-404 G+H：技能条装配核心（`morphRandomCandidates.ts`，零依赖纯函数）。
 * 用户 2026-11-25 拍板：威胁最高按对所选精灵的预估 / 未揭示来源按使用率前 6 截断 /
 * 协议确证（我方）不截断 / 任何敌方出战精灵恒占一格愿力（威胁最高 + 标注，不读敌方血脉）。
 * 候选收集 / 排序见 `random_skill_candidates.test.ts`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MORPH_RANDOM_RULES,
  buildRandomSkillDto,
  buildWishThreatDto,
  faceConfirmed,
  type StripDeps,
  type StripPetInput,
  type StripSide,
  type StripSideInput,
} from '../src/lib/morphRandomCandidates.ts';
import type { SkillAgainstRow, WishThreatResult } from '@web/wasm/battleCore';

const META: Record<string, { power: number; type: string; category: string }> = {
  借用: { power: 0, type: 'normal', category: 'status' },
  取念: { power: 0, type: 'normal', category: 'status' },
  复写: { power: 0, type: 'normal', category: 'status' },
  撞击: { power: 40, type: 'normal', category: 'physical' },
  水刃: { power: 115, type: 'water', category: 'physical' },
  闪燃: { power: 40, type: 'fire', category: 'physical' },
  火云车: { power: 140, type: 'fire', category: 'physical' },
  彗星: { power: 240, type: 'rock', category: 'magical' },
  寒风吹: { power: 70, type: 'ice', category: 'magical' },
  力量增效: { power: 0, type: 'fighting', category: 'status' },
  风墙: { power: 0, type: 'wind', category: 'defense' },
};
for (let i = 0; i < 10; i += 1) {
  META[`冷门${i}`] = { power: 60 + i, type: 'normal', category: 'physical' };
}
for (let i = 0; i < 3; i += 1) {
  META[`我方技${i}`] = { power: 90, type: 'normal', category: 'physical' };
}

/** 预估假实现：按名字查表（伤害 / 应对伤害），表里没有的技能不给行。 */
const THREATS: Record<string, Partial<SkillAgainstRow>> = {
  闪燃: { damage: 185, hp_percent: 45, counter_damage: 740, counter_hp_percent: 180, counter_capable: true },
  火云车: { damage: 300, hp_percent: 73, counter_damage: 300, counter_hp_percent: 73, counter_capable: false },
  彗星: { damage: 300, hp_percent: 73, counter_damage: 300, counter_hp_percent: 73, counter_capable: false },
  寒风吹: { damage: 61, hp_percent: 15, counter_damage: 61, counter_hp_percent: 15, counter_capable: false },
};

interface FakeOpts {
  /** 返回 ok=false 时的原因码（缺省 = 正常按 THREATS 出行）。 */
  previewFail?: string;
  wish?: WishThreatResult;
}

function fakeDeps(opts: FakeOpts = {}) {
  const calls: Array<{ side: StripSide; a: number; d: number; skills: object[] }> = [];
  const deps: StripDeps = {
    metaOf: (name) => META[name],
    snapSkillOf: (name) => (META[name] ? { name } : undefined),
    previewSkills: (side, a, d, skills) => {
      calls.push({ side, a, d, skills });
      if (opts.previewFail) return { ok: false, reason: opts.previewFail, rows: [] };
      return {
        ok: true,
        rows: skills.map((s) => {
          const name = (s as { name: string }).name;
          const t = THREATS[name] ?? {};
          return {
            name,
            power: META[name]?.power ?? 0,
            type: META[name]?.type ?? 'normal',
            category: META[name]?.category ?? 'physical',
            damage: t.damage ?? 50,
            hp_percent: t.hp_percent ?? 10,
            counter_damage: t.counter_damage ?? t.damage ?? 50,
            counter_hp_percent: t.counter_hp_percent ?? t.hp_percent ?? 10,
            hit_count: 1,
            counter_capable: t.counter_capable ?? false,
          };
        }),
      };
    },
    previewWishThreat: () =>
      opts.wish ?? { ok: true, element: 'fighting', damage: 420, hp_percent: 102, counter_damage: 630, counter_hp_percent: 153 },
  };
  return { deps, calls };
}

const side = (s: StripSide, activeIdx: number, pets: StripPetInput[]): StripSideInput => ({ side: s, activeIdx, pets });
const learnset = (names: string[], usageOf: (n: string, i: number) => number) =>
  names.map((name, i) => ({
    name,
    power: META[name]?.power ?? 0,
    type: META[name]?.type ?? 'normal',
    category: META[name]?.category ?? 'physical',
    usage: usageOf(name, i),
  }));

test('候选池规则表 = 技能库描述逐字（借用 / 取念 / 复写 各自的池），不在别处另立规则', () => {
  assert.deepEqual(Object.keys(MORPH_RANDOM_RULES).sort(), ['借用', '取念', '复写'].sort());
  assert.equal(MORPH_RANDOM_RULES['借用']?.pool, 'allyTeam');
  assert.equal(MORPH_RANDOM_RULES['取念']?.pool, 'opponentTeam');
  assert.equal(MORPH_RANDOM_RULES['复写']?.pool, 'ownLearnset');
});

test('已知面 / 推断面里没有变形技 ⇒ null（不占格）；出战位未知也是 null', () => {
  const actor: StripPetInput = { name: '甲', confirmedSkills: ['水刃', '闪燃', '撞击'] };
  const opp = side('enemy', 0, [{ name: '敌' }]);
  assert.equal(buildRandomSkillDto(side('my', 0, [actor]), opp, fakeDeps().deps), null);
  assert.equal(buildRandomSkillDto(side('my', -1, [{ ...actor, confirmedSkills: ['借用', '水刃'] }]), opp, fakeDeps().deps), null);
});

test('借用：候选 = 己方其他精灵的协议确证面里的攻击技，全部保留不截断，本体不占格', () => {
  const actor: StripPetInput = { name: '甲', confirmedSkills: ['借用', '水刃', '闪燃'] };
  const bench: StripPetInput = {
    name: '乙',
    // 变化 / 防御技不是威胁；与甲重合的「水刃」在排除集（已作为携带格呈现）。
    confirmedSkills: ['彗星', '寒风吹', '风墙', '力量增效', '水刃'],
  };
  const many: StripPetInput = {
    name: '丙',
    confirmedSkills: ['我方技0', '我方技1', '我方技2', '撞击'],
  };
  const { deps, calls } = fakeDeps();
  const out = buildRandomSkillDto(side('my', 0, [actor, bench, many]), side('enemy', 0, [{ name: '敌' }]), deps);
  assert.ok(out);
  assert.equal(out.morphName, '借用');
  assert.equal(out.morphEvidence, 'confirmed');
  assert.deepEqual(
    out.candidates.map((c) => [c.name, c.origin, c.owner]),
    [
      ['彗星', 'protocol', '乙'],
      ['寒风吹', 'protocol', '乙'],
      ['我方技0', 'protocol', '丙'],
      ['我方技1', 'protocol', '丙'],
      ['我方技2', 'protocol', '丙'],
      ['撞击', 'protocol', '丙'],
    ],
    '攻击技按威胁降序；变化 / 防御技不进榜；乙的「水刃」被排除；并列时按威力稳定排序',
  );
  assert.equal(out.candidates[0].threat?.counter_damage, 300, '预估取自注入的引擎结果');
  assert.equal(out.previewState, 'ok');
  assert.equal(out.unresolved, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].side, 'my');
  assert.deepEqual([calls[0].a, calls[0].d], [0, 0], '出击 = 甲（下标 0），受击 = 对面选中精灵');
});

test('取念（敌方）：对面携带面协议确证 ⇒ 全保留；有应对形态的按应对成功伤害排最前', () => {
  const enemy: StripPetInput = { name: '敌甲', observedSkills: ['取念'] };
  const mine = Array.from({ length: 6 }, (_, i): StripPetInput => ({
    name: `我${i}`,
    confirmedSkills: i === 0 ? ['闪燃', '水刃'] : ['我方技0', '我方技1', '我方技2'],
  }));
  const out = buildRandomSkillDto(side('enemy', 0, [enemy]), side('my', 0, mine), fakeDeps().deps);
  assert.ok(out);
  assert.equal(out.morphEvidence, 'observed', '施放观测到 ⇒ 证据 = observed');
  assert.equal(out.candidates.length, 5, '我方 6 只的面去重后 5 技（同名去重），不按使用率截断');
  assert.ok(out.candidates.every((c) => c.origin === 'protocol'));
  // 应对技按应对成功伤害（740）排最前；其余同为 50 ⇒ 按威力稳定排序（水刃 115 > 我方技 90）。
  assert.deepEqual(out.candidates.map((c) => c.name), ['闪燃', '水刃', '我方技0', '我方技1', '我方技2']);
  assert.equal(out.candidates[0].rank, 1);
});

test('未揭示来源：取该物种学习面，按使用率降序截断到前 6（origin = usage，带使用次数）', () => {
  const enemy: StripPetInput = { name: '敌甲', confirmedSkills: ['取念', '撞击', '水刃'] };
  const mine: StripPetInput = { name: '我', learnset: learnset([...Array.from({ length: 10 }, (_, i) => `冷门${i}`), '彗星'], (n, i) => (n === '彗星' ? 3 : i + 1)) };
  const out = buildRandomSkillDto(side('enemy', 0, [enemy]), side('my', 0, [mine]), fakeDeps().deps);
  assert.ok(out);
  assert.equal(out.candidates.length, 6);
  assert.ok(out.candidates.every((c) => c.origin === 'usage' && c.owner === '我'));
  // 截断按使用率（冷门9..5 = 10..6 次；彗星只有 3 次被截掉）；榜内再按威胁排。
  assert.deepEqual(out.candidates.map((c) => c.name).sort(), ['冷门9', '冷门8', '冷门7', '冷门6', '冷门5', '冷门4'].sort());
  assert.ok(!out.candidates.some((c) => c.name === '彗星'));
  assert.equal(out.candidates[0].name, '冷门9', '威力最大（69）⇒ 同伤害表下威胁键并列时按威力稳定排序');
});

test('复写：池 = 本宠学习面 − 已携带；学习面不是协议事实 ⇒ 仍按使用率截断', () => {
  const actor: StripPetInput = {
    name: '甲',
    confirmedSkills: ['复写', '水刃'],
    learnset: learnset(['水刃', ...Array.from({ length: 9 }, (_, i) => `冷门${i}`)], (_n, i) => 10 - i),
  };
  const out = buildRandomSkillDto(side('my', 0, [actor]), side('enemy', 0, [{ name: '敌' }]), fakeDeps().deps);
  assert.ok(out);
  assert.equal(out.candidates.length, 6);
  assert.ok(!out.candidates.some((c) => c.name === '水刃'), '已携带的在排除集');
  assert.ok(out.candidates.every((c) => c.origin === 'usage'));
});

test('变形技只在推断面里 ⇒ 证据 = inferred；推断面不进排除集', () => {
  const actor: StripPetInput = {
    name: '甲',
    inferredSkills: ['借用', '彗星'],
    learnset: learnset(['彗星'], () => 5),
  };
  const ally: StripPetInput = { name: '乙', confirmedSkills: ['彗星', '寒风吹'] };
  const out = buildRandomSkillDto(side('my', 0, [actor, ally]), side('enemy', 0, [{ name: '敌' }]), fakeDeps().deps);
  assert.ok(out);
  assert.equal(out.morphEvidence, 'inferred');
  assert.deepEqual(out.candidates.map((c) => c.name), ['彗星', '寒风吹'], '「彗星」只在推断面 ⇒ 不被排除');
});

test('协议面里有图鉴没有的技能 ⇒ 丢弃并计入 unresolved，状态如实为 partial', () => {
  const actor: StripPetInput = { name: '甲', confirmedSkills: ['借用', '水刃'] };
  const ally: StripPetInput = { name: '乙', confirmedSkills: ['未收录技', '彗星'] };
  assert.equal(faceConfirmed(ally), true);
  const out = buildRandomSkillDto(side('my', 0, [actor, ally]), side('enemy', 0, [{ name: '敌' }]), fakeDeps().deps);
  assert.ok(out);
  assert.deepEqual(out.candidates.map((c) => c.name), ['彗星']);
  assert.equal(out.unresolved, 1);
  assert.equal(out.previewState, 'partial');
});

test('引擎拒算 ⇒ unavailable + 原因码，候选仍按名单列出（威胁为空，不编数字）', () => {
  const actor: StripPetInput = { name: '甲', confirmedSkills: ['借用', '水刃'] };
  const ally: StripPetInput = { name: '乙', confirmedSkills: ['彗星', '寒风吹'] };
  const out = buildRandomSkillDto(
    side('my', 0, [actor, ally]),
    side('enemy', 0, [{ name: '敌' }]),
    fakeDeps({ previewFail: 'pet not combatant' }).deps,
  );
  assert.ok(out);
  assert.equal(out.previewState, 'unavailable');
  assert.equal(out.reason, 'pet not combatant');
  assert.equal(out.candidates.length, 2);
  assert.ok(out.candidates.every((c) => c.threat === null));
});

test('受击位未知 / 池为空：分别如实标 unavailable(no_defender) / no_candidates', () => {
  const actor: StripPetInput = { name: '甲', confirmedSkills: ['借用', '水刃'] };
  const ally: StripPetInput = { name: '乙', confirmedSkills: ['彗星', '寒风吹'] };
  const unknown = buildRandomSkillDto(side('my', 0, [actor, ally]), side('enemy', -1, []), fakeDeps().deps);
  assert.equal(unknown?.previewState, 'unavailable');
  assert.equal(unknown?.reason, 'no_defender');
  const empty = buildRandomSkillDto(side('my', 0, [actor]), side('enemy', 0, [{ name: '敌' }]), fakeDeps().deps);
  assert.equal(empty?.previewState, 'no_candidates');
  assert.deepEqual(empty?.candidates, []);
});

test('愿力威胁格：算得出带属性与应对值；不授予 / 链路不可用 / 精灵位未知 分别如实表达', () => {
  const enemy = side('enemy', 2, [{ name: '敌1' }, { name: '敌2' }, { name: '敌3' }]);
  const mine = side('my', 1, [{ name: '我1' }, { name: '我2' }]);
  const ok = buildWishThreatDto(enemy, mine, fakeDeps().deps);
  assert.deepEqual(ok, {
    state: 'ok',
    element: 'fighting',
    damage: 420,
    hp_percent: 102,
    counter_damage: 630,
    counter_hp_percent: 153,
    targetName: '我2',
  });

  const notGranted = buildWishThreatDto(
    enemy,
    mine,
    fakeDeps({ wish: { ok: false, reason: 'wish strike not granted or pet not combatant' } }).deps,
  );
  assert.equal(notGranted?.state, 'not_granted');

  const noSession = buildWishThreatDto(
    enemy,
    mine,
    fakeDeps({ wish: { ok: false, reason: 'no session' } }).deps,
  );
  assert.equal(noSession?.state, 'unavailable');
  const noWasm = buildWishThreatDto(enemy, mine, fakeDeps({ wish: { ok: false, reason: 'wasm_unavailable' } }).deps);
  assert.equal(noWasm?.state, 'unavailable');

  assert.equal(buildWishThreatDto(side('enemy', -1, []), mine, fakeDeps().deps), null);
});
