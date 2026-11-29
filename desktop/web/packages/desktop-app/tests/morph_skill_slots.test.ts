/**
 * 单测：变形技槽位折叠（2026-11-10 用户报障——借用槽累积）。
 *
 * 运行：`node --test tests/morph_skill_slots.test.ts`（Node 22 原生类型擦除；模块零依赖）
 *
 * 报障语义（用户原话）：随机技应**替换**借用槽、每回合变；只有非借用技固定。
 * 旧实现照单全收增长的 creature 动态栏 ⇒「借用的技能一直呈现 + 随机技往下占槽」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MORPH_SKILL_IDS,
  castMatchesCarried,
  collapseMorphSkillList,
  morphSlotOf,
  replaceMorphSlotInCarried,
} from '../src/lib/morphSkillSlots.ts';

const BORROW = 7020840; // 借用
const FIXED = [1001, 1002, 1003];

test('非变形宠：列表原样返回（不掺和）', () => {
  const ids = [2001, 2002, 2003, 2004];
  assert.deepEqual(collapseMorphSkillList(ids, FIXED), ids);
});

test('携带面缺席：不猜，原样返回（L1-019）', () => {
  const ids = [1001, BORROW, 3001, 3002, 3003];
  assert.deepEqual(collapseMorphSkillList(ids, null), ids);
  assert.deepEqual(collapseMorphSkillList(ids, []), ids);
});

test('报障形态：历史随机技累积 ⇒ 折叠回 固定3+最新1', () => {
  // wire 列表随战斗增长：固定3 + 借用本体 + 三回合各自的随机技
  const grown = [1001, 1002, 1003, BORROW, 3001, 3002, 3003];
  const carried = [...FIXED, BORROW];
  // 无 latest 提示 ⇒ 取列表末尾最新随机（结构性事实：追加序 = 时间序）
  assert.deepEqual(collapseMorphSkillList(grown, carried), [1001, 1002, 1003, 3003]);
  // 有施放观测的 latest ⇒ 用 latest
  assert.deepEqual(collapseMorphSkillList(grown, carried, 3002), [1001, 1002, 1003, 3002]);
});

test('首帧未随机：保留借用本体占位', () => {
  const first = [1001, 1002, 1003, BORROW];
  assert.deepEqual(collapseMorphSkillList(first, [...FIXED, BORROW]), [1001, 1002, 1003, BORROW]);
});

test('上限 4：多固定技时截断（防御 wire 超发）', () => {
  const grown = [1001, 1002, 1003, 1004, BORROW, 3001];
  const out = collapseMorphSkillList(grown, [1001, 1002, 1003, 1004, BORROW]);
  assert.ok(out.length <= 4, `应 ≤4，实际 ${out.length}`);
  assert.ok(out.includes(3001), '最新随机技必须在');
});

test('携带面变形槽替换：f25 静态列借用 ⇒ 展示替换为最新随机', () => {
  assert.deepEqual(replaceMorphSlotInCarried([1001, 1002, 1003, BORROW], 3002), [1001, 1002, 1003, 3002]);
  // 未观测到随机 ⇒ 保留占位
  assert.deepEqual(replaceMorphSlotInCarried([1001, 1002, 1003, BORROW], null), [1001, 1002, 1003, BORROW]);
  // 非变形携带面原样
  assert.deepEqual(replaceMorphSlotInCarried(FIXED, 3002), FIXED);
});

test('MORPH_SKILL_IDS 覆盖借用/复写/取念三技', () => {
  assert.ok(MORPH_SKILL_IDS.has(7020840) && MORPH_SKILL_IDS.has(7020860) && MORPH_SKILL_IDS.has(7020850));
});

// ── ADR-377 G27-2（2026-11-21）：变形槽来源标注 + 应对变体不误标 ────────────────
// 实机取证（ledger_1795194683221_650948_1）：深蓝鲸(404簇)携带面 = 天洪/等价交换/借用/洗礼，
// 0x131a 动态栏同一 slot3 先给出 毒囊(7120090，裘卡携带) 后滚成 重金属粉尘(7120290，403簇)。
// 毒囊/重金属粉尘 都是「借用」随机到的**己方队友技能**（技能描述逐字），不是串宠。

const CARRY_DEEPWHALE = [7050210, 7180210, 7020840, 7050400]; // 天洪/等价交换/借用/洗礼
const DYN_WITH_POISON = [7050400, 7050210, 7020840, 7120090, 7180210];

test('morphSlotOf：借用槽随机到队友技（毒囊）⇒ 给出变形本体+当前随机', () => {
  assert.deepEqual(morphSlotOf(DYN_WITH_POISON, CARRY_DEEPWHALE), {
    morphId: BORROW,
    rollId: 7120090,
  });
});

test('morphSlotOf：下一帧同槽滚成重金属粉尘 ⇒ 取列表末尾最新随机（结构性事实）', () => {
  const dyn = [7050400, 7050210, 7020840, 7120090, 7120290, 7180210];
  assert.deepEqual(morphSlotOf(dyn, CARRY_DEEPWHALE), { morphId: BORROW, rollId: 7120290 });
});

test('morphSlotOf：非变形宠/携带面缺席 ⇒ null（无变形证据不猜）', () => {
  assert.equal(morphSlotOf(DYN_WITH_POISON, [1001, 1002, 1003, 1004]), null);
  assert.equal(morphSlotOf(DYN_WITH_POISON, null), null);
});

test('morphSlotOf：动态栏只有变形技本体 ⇒ rollId=null（未抽到/未下发不冒充）', () => {
  assert.deepEqual(morphSlotOf([7050400, 7050210, BORROW, 7180210], CARRY_DEEPWHALE), {
    morphId: BORROW,
    rollId: null,
  });
});

test('castMatchesCarried：应对！变体（id+1）属于携带面，不误标变形', () => {
  const names = new Map<number, string>([
    [7120090, '毒囊'],
    [7120091, '应对！毒囊'],
    [7180210, '等价交换'],
    [7180211, '应对！等价交换'],
    [7020840, '借用'],
  ]);
  const nameOf = (id: number): string => names.get(id) ?? '';
  // 实机 R15：深蓝鲸施放 应对！等价交换(7180211)，7180210 在携带面 ⇒ 不是变形
  assert.equal(castMatchesCarried([7050210, 7180210, 7020840, 7050400], 7180211, nameOf), true);
  // 裘卡施放 应对！毒囊(7120091)，7120090 在携带面 ⇒ 不是变形
  assert.equal(castMatchesCarried([7120090, 7120120, 7020520, 7021130], 7120091, nameOf), true);
  // 借用随机到毒囊后施放「应对！毒囊」⇒ 携带面无毒囊（只有借用）⇒ 是真变形结果
  assert.equal(castMatchesCarried(CARRY_DEEPWHALE, 7120091, nameOf), false);
  // 名字表缺席 ⇒ 退化为 id 全等（不猜）
  assert.equal(castMatchesCarried([7180210], 7180211, () => ''), false);
  assert.equal(castMatchesCarried([7180210], 7180210, () => ''), true);
});
