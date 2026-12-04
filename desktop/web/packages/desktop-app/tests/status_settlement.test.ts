/**
 * ADR-456 P0：Rust 结算 JSON 解析 + 技能/存量合成单测。
 * 覆盖：直伤、结算、技能冻结即时、雪天冻线、免疫只拦新增、缺数不编。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  combineSettlement,
  parseStatusSettlement,
  type StatusSettlementView,
} from '../src/lib/statusSettlement.ts';

function settlement(over: Partial<StatusSettlementView> = {}): StatusSettlementView {
  return {
    ok: true,
    side: 'enemy',
    hp: 420,
    maxHp: 1000,
    fainted: false,
    statuses: [
      { kind: 'poisonMark', stacks: 2, perTick: 60, perLayer: 30, ticks: 1, total: 60 },
      { kind: 'poison', stacks: 5, perTick: 150, perLayer: 30, ticks: 1, total: 150 },
      { kind: 'parasite', stacks: 0, perTick: 0, perLayer: 20, ticks: 1, total: 0 },
      { kind: 'burn', stacks: 10, perTick: 200, perLayer: 20, ticks: 1, total: 200 },
    ],
    tickTotal: 410,
    burnDecayTo: 5,
    freeze: {
      stacks: 6,
      perLayer: 50,
      lineNow: 300,
      immune: false,
      immuneSource: null,
      weatherAdd: 2,
      weatherReplacedByMeteor: 0,
      lineAfterWeather: 400,
    },
    weather: 'Snow',
    weatherTurns: 2,
    assumptions: ['按当前状态结算（假设本回合不下场）'],
    ...over,
  };
}

test('解析 Rust camelCase JSON；ok=false / 坏 JSON ⇒ null', () => {
  const raw = JSON.stringify(settlement());
  const parsed = parseStatusSettlement(raw);
  assert.equal(parsed?.tickTotal, 410);
  assert.equal(parsed?.freeze.perLayer, 50);
  assert.equal(parsed?.freeze.lineAfterWeather, 400);
  assert.equal(parseStatusSettlement('{"ok":false,"reason":"bad_stacks_json"}'), null);
  assert.equal(parseStatusSettlement('not-json'), null);
  assert.equal(parseStatusSettlement(null), null);
});

test('直伤击杀：直伤 ≥ HP，优先于结算/冻结', () => {
  const c = combineSettlement(settlement(), 500, null);
  assert.equal(c?.lethal, 'direct');
});

test('结算击杀：直伤 84 + 存量 410 ≥ 420', () => {
  const c = combineSettlement(settlement(), 84, null);
  assert.equal(c?.tickTotal, 410);
  assert.equal(c?.lethal, 'settlement');
});

test('技能新增灼烧计入本次：引燃 +10 层 → +200，仍为结算击杀', () => {
  const c = combineSettlement(settlement(), 0, { burn: 10 });
  assert.equal(c?.deltaTick, 200);
  assert.equal(c?.tickTotal, 610);
  assert.equal(c?.lethal, 'settlement');
});

test('技能冻结即时检查：+5 层 → 死线 550 > 直伤后 420 ⇒ 冻结致死', () => {
  const c = combineSettlement(settlement({ tickTotal: 0 }), 0, { freeze: 5 });
  assert.equal(c?.freezeStacksAfterSkill, 11);
  assert.equal(c?.freezeLineAfterSkill, 550);
  assert.equal(c?.lethal, 'freeze');
});

test('雪天 +2 在 DoT 之后：HP 420 - 410 = 10 < 死线 400 ⇒ 冻结致死', () => {
  const c = combineSettlement(settlement(), 0, null);
  // 直伤 0 + 存量 410 = 410 < 420，未结算击杀；剩余 10 < 雪天后死线 400。
  assert.equal(c?.lethal, 'freeze');
});

test('免疫只拦新施加：已有 6 层死线仍算，技能 +5 冻被拦', () => {
  const c = combineSettlement(
    settlement({ tickTotal: 0, freeze: { ...settlement().freeze, immune: true } }),
    0,
    { freeze: 5 },
  );
  assert.equal(c?.freezeStacksAfterSkill, 6);
  assert.equal(c?.lethal, null);
});

test('目标阵亡/无结算 ⇒ null（界面不编数字）', () => {
  assert.equal(combineSettlement(null, 100, null), null);
  assert.equal(combineSettlement(settlement({ fainted: true }), 100, null), null);
  assert.equal(combineSettlement(settlement({ hp: 0 }), 100, null), null);
});
