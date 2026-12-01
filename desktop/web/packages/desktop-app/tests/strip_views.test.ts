/**
 * ADR-404 G+H：技能条新增格的页模型纯函数（`overlay/pageModel.ts`）。
 * 用户 2026-11-25 拍板：随机技不呈现本体、呈现威胁最高一技（点击看候选）/ 任何敌方出战精灵恒占
 * 一格愿力（威胁最高 + 标注）/ 受奉献加成的技能标出当前加成（啃咬、虫群）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  candidateEvidence,
  devotionBonusParts,
  devotionBonusText,
  mergedDevotionStacks,
  parseDevotionConsumers,
  parseRandomSkill,
  parseSelectionPreview,
  parseWishThreat,
  randomSkillPlaceholder,
  randomSkillCells,
  randomTopCell,
  selectionRowDamage,
  threatCellDamage,
  wishThreatCell,
  wishThreatCellDamage,
} from '../src/overlay/pageModel.ts';

const threat = (damage: number, hp: number, counterDamage = damage, counterHp = hp, capable = false) => ({
  damage,
  hp_percent: hp,
  counter_damage: counterDamage,
  counter_hp_percent: counterHp,
  counter_capable: capable,
});

const randomDto = (over: Record<string, unknown> = {}) => ({
  morphName: '借用',
  morphEvidence: 'confirmed',
  targetName: '敌方出战',
  previewState: 'ok',
  unresolved: 0,
  candidates: [
    { name: '闪燃', owner: '乙', origin: 'protocol', usage: null, power: 40, type: 'fire', category: 'physical', rank: 1, threat: threat(185, 45, 740, 180, true) },
    { name: '彗星', owner: '丙', origin: 'protocol', usage: null, power: 240, type: 'rock', category: 'magical', rank: 2, threat: threat(300, 73) },
    { name: '寒风吹', owner: '丙', origin: 'protocol', usage: null, power: 70, type: 'ice', category: 'magical', rank: 3, threat: null },
  ],
  ...over,
});

test('parseRandomSkill：全量解析；威胁缺字段 / 候选无名的行丢弃；状态码非法回落 unavailable', () => {
  const parsed = parseRandomSkill(randomDto());
  assert.ok(parsed);
  assert.equal(parsed.morphName, '借用');
  assert.equal(parsed.morphEvidence, 'confirmed');
  assert.equal(parsed.candidates.length, 3);
  assert.deepEqual(parsed.candidates[0].threat, threat(185, 45, 740, 180, true));
  assert.equal(parsed.candidates[2].threat, null);
  assert.equal(parseRandomSkill(null), null);
  assert.equal(parseRandomSkill({ candidates: [] }), null, '没有变形技名 ⇒ 不半解析上屏');
  const broken = parseRandomSkill(randomDto({
    previewState: 'weird',
    morphEvidence: 'nope',
    candidates: [{ owner: 'x' }, { name: '彗星', threat: { damage: 300 } }, { name: '水刃', threat: { damage: 115, hp_percent: 20 } }],
  }));
  assert.ok(broken);
  assert.equal(broken.previewState, 'unavailable');
  assert.equal(broken.morphEvidence, 'inferred');
  assert.deepEqual(broken.candidates.map((c) => [c.name, c.threat]), [['彗星', null], ['水刃', { damage: 115, hp_percent: 20, counter_damage: 0, counter_hp_percent: 0, counter_capable: false }]]);
});

test('parseWishThreat：ok / not_granted / 链路不可用；缺字段不带键；非对象 ⇒ null', () => {
  assert.deepEqual(parseWishThreat({ state: 'ok', element: 'fighting', damage: 420, hp_percent: 102, counter_damage: 630, counter_hp_percent: 153, targetName: '我方出战' }), {
    state: 'ok', element: 'fighting', damage: 420, hp_percent: 102, counter_damage: 630, counter_hp_percent: 153, targetName: '我方出战',
  });
  assert.deepEqual(parseWishThreat({ state: 'not_granted', targetName: '甲', reason: 'wish strike not granted or pet not combatant' }), {
    state: 'not_granted', targetName: '甲', reason: 'wish strike not granted or pet not combatant',
  });
  assert.equal(parseWishThreat({ state: 'whatever' })?.state, 'unavailable');
  assert.equal(parseWishThreat('x'), null);
  assert.equal(parseWishThreat(null), null);
});

test('parseDevotionConsumers：只收有名条目；缺数值按 0；非数组 ⇒ null（不做标注）', () => {
  assert.deepEqual(
    parseDevotionConsumers([{ name: '啃咬', power_per_stack: 20, hits_per_stack: 1, cost_per_stack: 2 }, { power_per_stack: 1 }, null]),
    [{ name: '啃咬', power_per_stack: 20, hits_per_stack: 1, cost_per_stack: 2 }],
  );
  assert.equal(parseDevotionConsumers(undefined), null);
  assert.equal(parseDevotionConsumers('x'), null);
});

test('threatCellDamage：应对值更高才挂「应对」键（counterDamageKey 单点）；两者皆 0 ⇒ undefined', () => {
  const withCounter = threatCellDamage(threat(185, 45, 740, 180, true));
  assert.deepEqual(withCounter, { typical: 185, pct: 45, counter: { typical: 740, pct: 180 } });
  assert.deepEqual(threatCellDamage(threat(300, 73, 300, 73, true)), { typical: 300, pct: 73 }, '应对值不变高 ⇒ 不挂键');
  assert.deepEqual(threatCellDamage(threat(300, 73, 450, 110, true)), { typical: 300, pct: 73, counter: { typical: 450, pct: 110 } });
  assert.equal(threatCellDamage(threat(0, 0)), undefined);
  assert.equal(threatCellDamage(null), undefined);
});

test('candidateEvidence：协议确证 / 使用率样本 / 可学未观测 三档文案', () => {
  assert.equal(candidateEvidence({ name: 'a', owner: '乙', origin: 'protocol', usage: null, power: 1, type: 'x', category: 'physical', rank: 1, threat: null }), '协议确证携带 · 来自乙');
  assert.equal(candidateEvidence({ name: 'a', owner: '丙', origin: 'usage', usage: 1234, power: 1, type: 'x', category: 'physical', rank: 1, threat: null }), '携带样本 1234 · 来自丙（携带面未揭示）');
  assert.equal(candidateEvidence({ name: 'a', owner: '丙', origin: 'usage', usage: 0, power: 1, type: 'x', category: 'physical', rank: 1, threat: null }), '可学未观测 · 来自丙（携带面未揭示）');
});

test('randomTopCell：取第一个尚未上屏的候选；全部已占格 ⇒ null；变形技本体不出现', () => {
  const random = parseRandomSkill(randomDto());
  assert.ok(random);
  const none = randomTopCell(random, () => false);
  assert.ok(none);
  assert.equal(none.marker, 'random');
  assert.equal(none.name, '闪燃', '威胁最高（应对成功 740）排第一');
  assert.equal(none.key, 'random|借用|闪燃');
  assert.match(none.sourceText ?? '', /「借用」可能变成 · 威胁最高（协议确证携带 · 来自乙）/);
  assert.ok(none.damage?.counter, '默认呈现应对成功值');
  assert.equal(none.name.includes('借用'), false, '变形技本体不呈现');

  const second = randomTopCell(random, (n) => n === '闪燃');
  assert.equal(second?.name, '彗星', '第一名已作为携带 / 参考格上屏 ⇒ 取下一个');

  assert.equal(randomTopCell(random, () => true), null, '候选全部已占格 ⇒ 不占格');
  assert.notEqual(randomTopCell(random, () => false)?.evidence, 'observed', '证据不到 observed（否则板路径会把它当携带格跳过）');
});

test('randomTopCell：不可算 / 部分未演算的状态写进来源文案，伤害为空时格内显示威力', () => {
  // 引擎拒算 ⇒ 主窗不给任何候选预估（threat 全空），只留名单与威力。
  const bare = (name: string) => ({ name, owner: '乙', origin: 'protocol', usage: null, power: 40, type: 'fire', category: 'physical', rank: 1, threat: null });
  const unavailable = parseRandomSkill(randomDto({ previewState: 'unavailable', reason: 'pet not combatant', candidates: [bare('闪燃')] }));
  const cell = unavailable ? randomTopCell(unavailable, () => false) : null;
  assert.ok(cell);
  assert.equal(cell.damage, undefined);
  assert.equal(cell.power, 40);
  assert.match(cell.sourceText ?? '', /暂不可算（pet not combatant）/);
  const partial = parseRandomSkill(randomDto({ previewState: 'partial', unresolved: 2 }));
  const partialCell = partial ? randomTopCell(partial, () => false) : null;
  assert.match(partialCell?.sourceText ?? '', /部分候选未演算（图鉴缺条目 2）/);
});

test('randomSkillPlaceholder：有候选 ⇒ 不占位；池为空 ⇒「候选未知」占位（不冒充有候选）', () => {
  const empty = parseRandomSkill(randomDto({ candidates: [], previewState: 'no_candidates' }));
  assert.ok(empty);
  const cell = randomSkillPlaceholder(empty);
  assert.ok(cell);
  assert.equal(cell.name, '借用（候选未知）');
  assert.equal(cell.marker, 'random');
  assert.equal(cell.damage, undefined);
  assert.equal(randomSkillPlaceholder(parseRandomSkill(randomDto())!), null);
});

test('randomSkillCells：钉选场下精灵时技能条自己装随机格用的单点——首取未上屏的威胁最高候选，否则占位或空', () => {
  const random = parseRandomSkill(randomDto());
  assert.ok(random);
  assert.deepEqual(
    randomSkillCells(random, () => false).map((c) => [c.key, c.marker]),
    [['random|借用|闪燃', 'random']],
  );
  // 闪燃已在技能条上（携带 / 参考格）⇒ 取下一个未上屏的候选，不重复出格。
  assert.equal(randomSkillCells(random, (n) => n === '闪燃')[0]?.name, '彗星');
  // 候选全部已上屏 ⇒ 不占格（不硬塞重复格）。
  assert.deepEqual(randomSkillCells(random, () => true), []);
  assert.deepEqual(randomSkillCells(null, () => false), []);
  const empty = parseRandomSkill(randomDto({ candidates: [], previewState: 'no_candidates' }));
  assert.deepEqual(
    randomSkillCells(empty, () => false).map((c) => c.name),
    ['借用（候选未知）'],
  );
});

test('parseSelectionPreview：全量解析（板行同序 rows）；无名/无 id 行丢弃；状态非法回落 unavailable', () => {
  const parsed = parseSelectionPreview({
    attackerIdx: 1,
    targetIdx: 0,
    attackerName: '花衣蝶',
    targetName: '冰钻布鲁斯',
    state: 'ok',
    rows: [
      { skillId: 7130330, name: '振翅', damage: 0, hp_percent: 0, counter_damage: 0, counter_hp_percent: 0, counter_capable: false, hit_count: 1 },
      { skillId: 7130280, name: '虫群', damage: 120, hp_percent: 33.6, counter_damage: 120, counter_hp_percent: 33.6, counter_capable: false, hit_count: 2 },
      { skillId: 0, name: '坏行' },
    ],
  });
  assert.ok(parsed);
  assert.deepEqual([parsed.attackerIdx, parsed.targetIdx], [1, 0]);
  assert.equal(parsed.rows.length, 2, 'skillId<=0 的行丢弃');
  assert.deepEqual(parsed.rows.map((r) => r.skillId), [7130330, 7130280], '顺序即板行顺序');
  assert.equal(parseSelectionPreview(null), null);
  assert.equal(parseSelectionPreview('x'), null);
  assert.equal(parseSelectionPreview({ state: 'weird' })?.state, 'unavailable');
});

test('selectionRowDamage：应对值更高才挂「应对」键；两者皆 0 ⇒ undefined（不显示假 0）', () => {
  const row = (damage: number, hp: number, cd = damage, ch = hp, cap = false) => ({
    skillId: 1, name: 'x', damage, hp_percent: hp, counter_damage: cd, counter_hp_percent: ch, counter_capable: cap, hit_count: 1,
  });
  assert.deepEqual(selectionRowDamage(row(120, 33.6)), { typical: 120, pct: 33.6 });
  assert.deepEqual(selectionRowDamage(row(185, 45, 740, 180, true)), {
    typical: 185, pct: 45, counter: { typical: 740, pct: 180 },
  });
  assert.equal(selectionRowDamage(row(0, 0)), undefined);
});

test('wishThreatCell：算出 ⇒ 带 isWishStrike 的愿力格（属性标注 + 应对默认值）；未算出 ⇒ null', () => {  const ok = parseWishThreat({ state: 'ok', element: 'fighting', damage: 420, hp_percent: 102, counter_damage: 630, counter_hp_percent: 153, targetName: '我方出战' });
  const cell = ok ? wishThreatCell(ok, (e) => (e === 'fighting' ? '武' : e)) : null;
  assert.ok(cell);
  assert.equal(cell.isWishStrike, true, '不带此标记板路径不会追加愿力格');
  assert.equal(cell.name, '愿力冲击');
  assert.equal(cell.type, 'fighting', '系别给图标（JN_yuanlichongji_{系别}）');
  assert.match(cell.sourceText ?? '', /威胁最高（武系 · 敌方血脉未揭示）/);
  assert.deepEqual(cell.damage, { typical: 420, pct: 102, counter: { typical: 630, pct: 153 } });
  const missing = parseWishThreat({ state: 'ok', targetName: 'x' });
  assert.equal(missing ? wishThreatCell(missing, (e) => e) : null, null, '没有属性 / 伤害 ⇒ null（调用方放占位）');
  const notGranted = parseWishThreat({ state: 'not_granted', targetName: 'x' });
  assert.equal(notGranted ? wishThreatCell(notGranted, (e) => e) : null, null);
  assert.equal(wishThreatCellDamage({ state: 'ok', targetName: 'x' }), undefined);
});

const RULE = { name: '虫群', power_per_stack: 20, hits_per_stack: 1, cost_per_stack: 2 };

test('mergedDevotionStacks：旧别名归并到语义键，同名相加不出两枚；非正数丢弃', () => {
  assert.deepEqual(mergedDevotionStacks({ fly_cut: 2, power: 1, swarm: 3, doze: 0, cocoon: 1.5 }), { power: 3, combo: 3, lifesteal: 1.5 });
  assert.deepEqual(mergedDevotionStacks(undefined), {});
});

test('devotionBonusText：格上只标「奉献」（ADR-439 D6），明细由 devotionBonusParts 提供；0 层不带', () => {
  // ADR-439 D6（2026-12-01 用户口径「标一个奉献就可以了，顶部有具体的奉献项目」）：
  // tag 恒为「奉献」，明细拆到 devotionBonusParts（title/hover 用）。
  assert.equal(devotionBonusText(RULE, { power: 2, combo: 2 }), '奉献');
  assert.equal(devotionBonusParts(RULE, { power: 2, combo: 2 }), '威力+40·连击+2');
  assert.equal(devotionBonusText(RULE, { fly_cut: 1, doze: 1 }), '奉献');
  assert.equal(devotionBonusParts(RULE, { fly_cut: 1, doze: 1 }), '威力+20·能耗−2');
  assert.equal(devotionBonusText(RULE, { lifesteal: 3, poison: 2 }), null, '吸血 / 中毒不影响伤害公式 ⇒ 不标');
  assert.equal(devotionBonusParts(RULE, { lifesteal: 3, poison: 2 }), null);
  assert.equal(devotionBonusText(RULE, undefined), null);
  assert.equal(devotionBonusText({ name: 'x', power_per_stack: 0, hits_per_stack: 0, cost_per_stack: 0 }, { power: 5 }), null);
});
