/**
 * ADR-404 G+H：随机技候选池与排序（`morphRandomCandidates.ts` 纯函数）。
 * 用户 2026-11-25 拍板：威胁最高按对所选精灵的预估 / 未揭示来源按使用率前 6 截断 /
 * 我方（协议确证）不截断 / 不呈现变形技本身。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectRandomCandidates,
  rankRandomCandidates,
  threatKeyOf,
  UNREVEALED_CANDIDATE_LIMIT,
  type CandidateThreat,
  type RandomCandidateSource,
} from '../src/lib/morphRandomCandidates.ts';

const proto = (name: string, owner: string, power = 80): RandomCandidateSource => ({
  name, owner, origin: 'protocol', usage: null, power, type: 'normal', category: 'physical',
});
const usage = (name: string, owner: string, count: number, power = 80): RandomCandidateSource => ({
  name, owner, origin: 'usage', usage: count, power, type: 'normal', category: 'physical',
});

test('变形技正名不在规则表 ⇒ 无候选（不猜）', () => {
  assert.deepEqual(collectRandomCandidates({ morphName: '撞击', allyTeam: [proto('a', 'x')], opponentTeam: [], ownLearnset: [], excluded: [] }), []);
  assert.deepEqual(collectRandomCandidates({ morphName: '', allyTeam: [], opponentTeam: [proto('a', 'x')], ownLearnset: [], excluded: [] }), []);
});

test('池选择跟随技能库规则：借用 = 己方其他 / 取念 = 对面 / 复写 = 本宠学习面', () => {
  const base = {
    allyTeam: [proto('甲技', '队友A')],
    opponentTeam: [proto('敌技', '敌方X')],
    ownLearnset: [proto('自学技', '自己')],
    excluded: [],
  };
  assert.deepEqual(collectRandomCandidates({ ...base, morphName: '借用' }).map((c) => c.name), ['甲技']);
  assert.deepEqual(collectRandomCandidates({ ...base, morphName: '取念' }).map((c) => c.name), ['敌技']);
  assert.deepEqual(collectRandomCandidates({ ...base, morphName: '复写' }).map((c) => c.name), ['自学技']);
});

test('只留攻击技：变化 / 防御技与 0 威力不进威胁榜；排除集生效', () => {
  const out = collectRandomCandidates({
    morphName: '取念',
    allyTeam: [],
    opponentTeam: [
      proto('力量增效', '敌方X', 0),
      { ...proto('风墙', '敌方X', 0), category: 'defense' },
      proto('水刃', '敌方X', 115),
    ],
    ownLearnset: [],
    excluded: [],
  });
  assert.deepEqual(out.map((c) => c.name), ['水刃']);
  assert.deepEqual(
    collectRandomCandidates({ morphName: '取念', allyTeam: [], opponentTeam: [proto('水刃', '敌方X', 115)], ownLearnset: [], excluded: ['水刃'] }),
    [],
  );
});

test('未揭示来源（usage）按使用率降序截断到前 6；协议确证来源（protocol）不截断', () => {
  const ten = Array.from({ length: 10 }, (_, i) => usage(`冷门${i}`, '敌方X', i + 1));
  const out = collectRandomCandidates({ morphName: '复写', allyTeam: [], opponentTeam: [], ownLearnset: ten, excluded: [] });
  assert.equal(out.length, UNREVEALED_CANDIDATE_LIMIT);
  assert.deepEqual(
    out.map((c) => c.name),
    ['冷门9', '冷门8', '冷门7', '冷门6', '冷门5', '冷门4'],
    '使用次数最高的 6 个（10..5）保留',
  );
  const many = Array.from({ length: 12 }, (_, i) => proto(`我方技${i}`, '队友'));
  const mine = collectRandomCandidates({ morphName: '借用', allyTeam: many, opponentTeam: [], ownLearnset: [], excluded: [] });
  assert.equal(mine.length, 12, '协议确证的候选不截断');
});

test('混合池：协议确证的全保留在前，未揭示的截断在后；同名时协议确证胜出', () => {
  const out = collectRandomCandidates({
    morphName: '取念',
    allyTeam: [],
    opponentTeam: [
      usage('彗星', '敌A', 50, 240),
      proto('彗星', '我方B', 240),
      usage('升龙咆哮', '敌A', 40, 200),
      ...Array.from({ length: 7 }, (_, i) => usage(`杂${i}`, '敌C', 10 - i)),
      proto('寒风吹', '我方B', 70),
    ],
    ownLearnset: [],
    excluded: [],
  });
  const protocolPart = out.filter((c) => c.origin === 'protocol').map((c) => c.name);
  const usagePart = out.filter((c) => c.origin === 'usage');
  assert.deepEqual(protocolPart, ['彗星', '寒风吹'], '协议确证全保留，且同名「彗星」归协议确证');
  assert.equal(usagePart.length, 6, '未揭示来源截断到 6');
  assert.deepEqual(usagePart.slice(0, 2).map((c) => c.name), ['升龙咆哮', '杂0']);
});

test('威胁排序键：有应对形态按应对成功伤害，否则按普通伤害；无预估垫底', () => {
  const threat = (counterCapable: boolean, damage: number, counterDamage = damage): CandidateThreat => ({
    damage, hp_percent: 10, counter_damage: counterDamage, counter_hp_percent: 10, counter_capable: counterCapable,
  });
  const table = new Map<string, CandidateThreat>([
    ['闪燃', threat(true, 185, 740)],
    ['火云车', threat(false, 300)],
  ]);
  const of = (name: string) => table.get(name) ?? null;
  assert.equal(threatKeyOf(proto('闪燃', 'x'), of), 740, '应对技按应对成功伤害');
  assert.equal(threatKeyOf(proto('火云车', 'x'), of), 300);
  assert.equal(threatKeyOf(proto('未演算', 'x'), of), -1);
});

test('排序：威胁键降序，同键按来源硬 → 使用率 → 威力稳定；不丢候选并给名次', () => {
  const table = new Map<string, CandidateThreat>([
    ['闪燃', { damage: 185, hp_percent: 45, counter_damage: 740, counter_hp_percent: 180, counter_capable: true }],
    ['火云车', { damage: 300, hp_percent: 73, counter_damage: 300, counter_hp_percent: 73, counter_capable: false }],
    ['彗星', { damage: 300, hp_percent: 73, counter_damage: 300, counter_hp_percent: 73, counter_capable: false }],
  ]);
  const ranked = rankRandomCandidates(
    [usage('彗星', '敌A', 5, 240), proto('未演算', '我方B'), proto('火云车', '我方B', 140), usage('闪燃', '敌A', 99, 40)],
    (name) => table.get(name) ?? null,
  );
  assert.deepEqual(
    ranked.map((c) => [c.name, c.rank]),
    [['闪燃', 1], ['火云车', 2], ['彗星', 3], ['未演算', 4]],
  );
  assert.equal(ranked[0].threat?.counter_damage, 740);
  assert.equal(ranked[3].threat, null, '预估缺席的候选仍列出，threat = null');
});
