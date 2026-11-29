/**
 * F-40/F-41 修复回归冒烟（2026-10-07 · 悬浮助手台账两项收口）。
 *
 * F-41（行动行归属缺失）：`attributeByCatalog`（protocolTruthFeed 真模块导出的纯函数）
 * 判定向量——
 * - 池零命中后图鉴反查：唯一命中精确到精灵 / 同侧多候选只定侧别 / 跨侧歧义 crossSide
 *   （调用方回合行动收敛，本函数不猜）；
 * - 特性段（200xxx 不入池 = F-41 主诉场景）按特性名反查，含包含式匹配；
 * - 名单昵称不在图鉴索引 ⇒ 跳过不误报（V42j 口径：0x3bc 可能是玩家昵称）；
 * - 形态后缀剥离（nameKey）：roster 名带「（形态）」仍可命中索引物种键。
 *
 * F-40（军师敌方预测越池）：`pickEnforceTargetSlot`（assistantAutoPoller 真模块导出的
 * 纯函数）槽位决策向量——
 * - 占位槽（未知精灵N）优先、幻影槽（名单闭包外）次之（ov_320/470 原案：黑猫密探/
 *   彩虹独角兽幻影滞留板凳即越池来源）；
 * - 场上槽避让：存在非场上候选时不选场上（防中途换血打断推演）；
 * - 仅场上为幻影/占位时才落场上；6 槽全被名单闭包占用 ⇒ -1（无可落槽，不硬造）；
 * - 空名槽同占位槽语义。
 *
 * 运行：node build_smoke_f40f41.mjs && node smoke_f40f41.out.mjs
 */
import * as assert from 'node:assert';
import { attributeByCatalog } from './src/lib/protocolTruthFeed';
import { pickEnforceTargetSlot } from './src/lib/assistantAutoPoller';

let passed = 0;
function ok(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

// ── 测试索引：物种名 → { 学习面技能 id 集, 特性名集 }（形态同物种并集口径）──
const index = new Map<string, { skillIds: Set<number>; traitNames: Set<string> }>([
  ['黑猫巫师', { skillIds: new Set([7050201]), traitNames: new Set(['目空']) }],
  ['白金独角兽', { skillIds: new Set([7050202]), traitNames: new Set(['圣光守护']) }],
  ['翼龙', { skillIds: new Set([7050201, 7050203]), traitNames: new Set(['飞行专家']) }],
  ['化蝶', { skillIds: new Set([7130001]), traitNames: new Set(['蜕变']) }],
]);

console.log('F-41 attributeByCatalog（图鉴反查归属）：');
ok('唯一命中 → 精确到精灵（敌侧）', () => {
  const r = attributeByCatalog(7050202, false, '', [
    { side: 'my', names: ['黑猫巫师'] },
    { side: 'enemy', names: ['白金独角兽', '翼龙'] },
  ], index);
  assert.deepStrictEqual(r, { side: 'enemy', pet: '白金独角兽', candidates: 1, crossSide: false });
});
ok('同侧多候选 → 只定侧别（pet 置空，行文补前缀）', () => {
  const r = attributeByCatalog(7050201, false, '', [
    { side: 'my', names: ['化蝶'] },
    { side: 'enemy', names: ['黑猫巫师', '翼龙'] },
  ], index);
  assert.deepStrictEqual(r, { side: 'enemy', pet: '', candidates: 2, crossSide: false });
});
ok('跨侧歧义 → crossSide（调用方回合收敛，本函数不猜）', () => {
  const r = attributeByCatalog(7050201, false, '', [
    { side: 'my', names: ['黑猫巫师'] },
    { side: 'enemy', names: ['翼龙'] },
  ], index);
  assert.deepStrictEqual(r, { side: 'unknown', pet: '', candidates: 2, crossSide: true });
});
ok('特性段（200xxx 不入池）按特性名反查 → 精确到精灵', () => {
  const r = attributeByCatalog(2000295, true, '目空', [
    { side: 'my', names: ['翼龙'] },
    { side: 'enemy', names: ['黑猫巫师'] },
  ], index);
  assert.deepStrictEqual(r, { side: 'enemy', pet: '黑猫巫师', candidates: 1, crossSide: false });
});
ok('特性名包含式匹配（索引长名 ⊃ 施放短名）', () => {
  const r = attributeByCatalog(2000296, true, '守护', [
    { side: 'my', names: ['白金独角兽'] },
    { side: 'enemy', names: ['翼龙'] },
  ], index);
  assert.deepStrictEqual(r, { side: 'my', pet: '白金独角兽', candidates: 1, crossSide: false });
});
ok('名单昵称不在索引 ⇒ 跳过不误报（剩余唯一候选可采信）', () => {
  const r = attributeByCatalog(7050201, false, '', [
    { side: 'my', names: ['黑猫巫师'] },
    { side: 'enemy', names: ['放哨小狐獴'] }, // 玩家昵称（V42j），图鉴无此键
  ], index);
  assert.deepStrictEqual(r, { side: 'my', pet: '黑猫巫师', candidates: 1, crossSide: false });
});
ok('零命中 → unknown（挂起用户点选路径保持）', () => {
  const r = attributeByCatalog(9999999, false, '', [
    { side: 'my', names: ['黑猫巫师'] },
    { side: 'enemy', names: ['翼龙'] },
  ], index);
  assert.deepStrictEqual(r, { side: 'unknown', pet: '', candidates: 0, crossSide: false });
});
ok('形态后缀剥离：roster「化蝶（平常的样子）」命中索引键「化蝶」', () => {
  const r = attributeByCatalog(7130001, false, '', [
    { side: 'my', names: [] },
    { side: 'enemy', names: ['化蝶（平常的样子）'] },
  ], index);
  assert.deepStrictEqual(r, { side: 'enemy', pet: '化蝶（平常的样子）', candidates: 1, crossSide: false });
});

console.log('F-40 pickEnforceTargetSlot（名单执行槽位决策）：');
// 名单闭包判定（测试用精确匹配；真链路 = nameMatches ∪ 同进化家族）
const rosterHas = (roster: string[]) => (pn: string) => roster.includes(pn);
const ROSTER = ['黑猫巫师', '白金独角兽', '圣水守护', '雪影娃娃', '寂灭骨龙', '尖嘴狐仙'];

ok('F-40 原案：幻影板凳 + 占位并存 ⇒ 占位槽优先（幻影随后逐名消化）', () => {
  // ov_320/470 实证形态：黑猫密探/彩虹独角兽 = 视觉误识别幻影；未知精灵N = 未揭示占位。
  const pets = [
    { name: '黑猫密探' }, { name: '未知精灵2' }, { name: '彩虹独角兽' },
    { name: '白金独角兽' }, { name: '未知精灵5' }, { name: '黑猫巫师' },
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 1, kind: 'placeholder' });
});
ok('占位耗尽 ⇒ 落幻影槽（越池名字的板凳位被名单真身替换）', () => {
  const pets = [
    { name: '白金独角兽' }, { name: '黑猫密探' }, { name: '彩虹独角兽' },
    { name: '黑猫巫师' }, { name: '圣水守护' }, { name: '雪影娃娃' },
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 1, kind: 'phantom' });
});
ok('场上槽避让：幻影在场上、场下有占位 ⇒ 选场下（防中途换血打断推演）', () => {
  const pets = [
    { name: '黑猫密探' }, { name: '未知精灵2' }, { name: '白金独角兽' },
    { name: '黑猫巫师' }, { name: '圣水守护' }, { name: '雪影娃娃' },
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 1, kind: 'placeholder' });
});
ok('仅场上为幻影 ⇒ 才落场上（原位换真身，与揭示链首揭语义一致）', () => {
  const pets = [
    { name: '黑猫密探' }, { name: '白金独角兽' }, { name: '黑猫巫师' },
    { name: '圣水守护' }, { name: '雪影娃娃' }, { name: '寂灭骨龙' },
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 0, kind: 'phantom' });
});
ok('6 槽全被名单闭包占用 ⇒ -1（无可落槽，不硬造第七槽）', () => {
  const pets = ROSTER.map((name) => ({ name }));
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: -1, kind: 'none' });
});
ok('空名槽同占位语义（防御旧数据空名）', () => {
  const pets = [
    { name: '黑猫巫师' }, { name: null }, { name: '白金独角兽' },
    { name: '圣水守护' }, { name: '雪影娃娃' }, { name: '寂灭骨龙' },
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 1, kind: 'placeholder' });
});

console.log(`smoke_f40f41: ${passed} passed`);
