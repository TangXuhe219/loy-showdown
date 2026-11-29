/**
 * 技能格组合分配守卫（ADR-363）——锁死三份用户裁定的收敛数字。
 *
 * 出处：CORR-RECOG-035（真技能优先/使用率前4/威胁3候选）+ 三页重构 §3.2
 * （k 收敛 4+3/1+4+2/2+3+2/3+2+2/4+折叠；随机 2~3 格压威胁到 1）+ 11-12 局2
 * （携带→使用率→…→愿力恒占最后一格）。
 * ★ ADR-404 G+H（2026-11-25）：各类的取舍与计数不变，只有**位置**口径变了——
 * 单列滚动区里「最后」= 看不到 ⇒ 顺序改「携带 → 愿力 → 随机 → 使用率 → 威胁」；
 * 随机只占 1 格时不再套「随机 2~3 格」的旧配比，省下的格给使用率 / 威胁补满。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { composeSkillSlots, pickLatestSlotPerSkill, sortByProtocolSlots } from '../src/lib/skillSlotComposition.ts';

const n = (arr: number[]) => arr.map((x) => `s${x}`);

test('k 收敛数字（与用户口述校验）：k=0→4+3 / k=1→1+4+2 / k=2→2+3+2 / k=3→3+2+2', () => {
  const run = (k: number) =>
    composeSkillSlots({
      observed: n([1, 2, 3, 4].slice(0, k)),
      usage: n([11, 12, 13, 14]),
      random: [],
      threat: n([21, 22, 23]),
      extra: [], // 无愿力时数字与文档逐字一致
    });
  const count = (r: ReturnType<typeof composeSkillSlots<string>>, kind: string) =>
    r.slots.filter((x) => x.kind === kind).length;
  const r0 = run(0);
  assert.deepEqual([count(r0, 'usage'), count(r0, 'threat')], [4, 3]);
  assert.equal(r0.slots.length, 7);
  const r1 = run(1);
  assert.deepEqual([count(r1, 'observed'), count(r1, 'usage'), count(r1, 'threat')], [1, 4, 2]);
  const r2 = run(2);
  assert.deepEqual([count(r2, 'observed'), count(r2, 'usage'), count(r2, 'threat')], [2, 3, 2]);
  const r3 = run(3);
  assert.deepEqual([count(r3, 'observed'), count(r3, 'usage'), count(r3, 'threat')], [3, 2, 2]);
});

test('愿力格紧随携带（ADR-404 G+H 改位，计数沿用 11-12）：挤威胁不挤使用率，威胁有候选时 ≥1', () => {
  const r = composeSkillSlots({
    observed: n([1]),
    usage: n([11, 12, 13, 14]),
    random: [],
    threat: n([21, 22, 23]),
    extra: n([31]),
  });
  const kindCount = (k: string) => r.slots.filter((x) => x.kind === k).length;
  assert.equal(kindCount('usage'), 4); // 前 4 保住（CORR-RECOG-035）
  assert.equal(kindCount('threat'), 1); // 被挤但 ≥1（有候选）
  assert.equal(r.slots[1].kind, 'extra', '愿力排在携带之后（单列滚动区里「最后」= 看不到）');
  assert.equal(r.slots.length, 7);
});

test('顺序 = 携带 → 愿力 → 随机 → 使用率 → 威胁（ADR-404 G+H）', () => {
  const r = composeSkillSlots({
    observed: n([1]),
    usage: n([11, 12, 13, 14]),
    random: n([51, 52, 53]),
    threat: n([21]),
    extra: n([31]),
  });
  assert.deepEqual(
    r.slots.map((x) => x.kind),
    ['observed', 'extra', 'random', 'random', 'random', 'usage', 'usage'],
  );
});

test('随机只占 1 格（威胁最高一技，候选明细进二级卡）：省下的格给使用率 / 威胁补满，不留空格', () => {
  const r = composeSkillSlots({
    observed: n([1]),
    usage: n([11, 12, 13, 14]),
    random: n([51]),
    threat: n([21, 22]),
    extra: n([31]),
  });
  assert.deepEqual(
    r.slots.map((x) => x.kind),
    ['observed', 'extra', 'random', 'usage', 'usage', 'usage', 'threat'],
    '1 携带 + 愿力 + 随机 + 3 使用率 + 1 威胁（威胁有候选保 ≥1）= 7',
  );
});

test('随机技占格（10-28 示例）：k=1 + 3 随机 + 1 威胁 + 2 常见 = 7（无愿力）', () => {
  const r = composeSkillSlots({
    observed: n([1]),
    usage: n([11, 12, 13, 14]),
    random: n([51, 52, 53]),
    threat: n([21, 22]),
    extra: [],
  });
  const kindCount = (k: string) => r.slots.filter((x) => x.kind === k).length;
  assert.equal(kindCount('observed'), 1);
  assert.equal(kindCount('random'), 3);
  assert.equal(kindCount('threat'), 1); // 有随机时威胁压到 1
  assert.equal(kindCount('usage'), 2);
  assert.equal(r.slots.length, 7);
});

test('★全展（2026-11-20 拍板推翻 k=4 折叠）：k=6 ⇒ 6 技全占 + 余格补位，不折叠（maxSkills 缺省=旧口径）', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4, 5, 6]),
    usage: n([11, 12]),
    random: n([51]),
    threat: n([21]),
    extra: n([31]),
  });
  const kindCount = (k: string) => r.slots.filter((x) => x.kind === k).length;
  assert.equal(kindCount('observed'), 6); // 6 技全部占格（不再压到 4）
  assert.equal(r.slots.length, 7); // 6 + 余 1 格（愿力）
  assert.equal(r.slots[6].kind, 'extra');
  assert.equal(r.collapsed.length, 0);
});

test('★全展：首领化 7 技 ⇒ 7 格全是已观测（格满，余候选不出格）', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4, 5, 6, 7]),
    usage: n([11]),
    random: [],
    threat: n([21]),
    extra: n([31]),
  });
  assert.equal(r.slots.length, 7);
  assert.ok(r.slots.every((x) => x.kind === 'observed'));
  // 格满时不折叠也不占格：愿力/usage/threat 让位（全展优先——用户拍板）。
  assert.equal(r.collapsed.length, 0);
});

test('★全展：k=4 常规满携带（maxSkills 缺省=旧口径）⇒ 4 技 + 愿力 + 威胁保 1 + 使用率 1', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4]),
    usage: n([11, 12]),
    random: [],
    threat: n([21]),
    extra: n([31]),
  });
  assert.deepEqual(
    r.slots.map((x) => x.kind),
    ['observed', 'observed', 'observed', 'observed', 'extra', 'usage', 'threat'],
  );
  assert.equal(r.collapsed.length, 0);
});

test('★全展：>7 才折叠（8 技 ⇒ 7 占格 + 1 折叠）', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4, 5, 6, 7, 8]),
    usage: [],
    random: [],
    threat: [],
    extra: [],
  });
  assert.equal(r.slots.length, 7);
  assert.equal(r.collapsed.length, 1);
});

test('池不足 ⇒ 实际格数少于 total（不造假格）', () => {
  const r = composeSkillSlots({
    observed: n([1]),
    usage: n([11]),
    random: [],
    threat: [],
    extra: [],
  });
  assert.equal(r.slots.length, 2);
});

test('random 只在候选非空时占格（无池数据时走常规 4+3 分支）', () => {
  const r = composeSkillSlots({
    observed: n([1]),
    usage: n([11, 12, 13, 14]),
    random: [],
    threat: n([21, 22]),
    extra: [],
  });
  const kindCount = (k: string) => r.slots.filter((x) => x.kind === k).length;
  assert.equal(kindCount('random'), 0);
  assert.equal(kindCount('threat'), 2);
  assert.equal(kindCount('usage'), 4);
});

// ── ★ ADR-377 G27-1（2026-11-21 用户裁定）：面完整后只留「愿力 + 随机可能」 ──────
//
// 用户原话（2026-11-21）：
// 「对于只有 4 个技能的精灵，观测技能到 4 个时，剩余的格子只保留高威胁愿力和随机到的
//  可能的技能」「对于有 7 个技能的精灵，剩余一个格子只展示可能的随机技能」。

const kindsOf = (r: ReturnType<typeof composeSkillSlots<string>>) => r.slots.map((x) => x.kind);

test('★4 技上限 k=4：不再补使用率/威胁（参考不成立），愿力紧随携带（第 5 格）', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4]),
    usage: n([11, 12]),
    random: [],
    threat: n([21]),
    extra: n([31]),
    maxSkills: 4,
  });
  assert.deepEqual(kindsOf(r), ['observed', 'observed', 'observed', 'observed', 'extra']);
  assert.equal(r.collapsed.length, 0);
});

test('★4 技上限 k=4 + 随机候选：4 观测 + 愿力（第 5 格）+ 2 随机（共 7）', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4]),
    usage: n([11, 12]),
    random: n([51, 52, 53]),
    threat: n([21]),
    extra: n([31]),
    maxSkills: 4,
  });
  assert.deepEqual(kindsOf(r), [
    'observed', 'observed', 'observed', 'observed', 'extra', 'random', 'random',
  ]);
  assert.equal(r.slots[4].kind, 'extra', '4 携带 ⇒ 愿力 = 第 5 格（与用户确认的样品口径一致）');
});

test('★4 技上限 k=4 + 愿力被排除（extra 空）：余 3 格全给随机候选', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4]),
    usage: n([11]),
    random: n([51, 52, 53, 54]),
    threat: n([21]),
    extra: [],
    maxSkills: 4,
  });
  assert.deepEqual(kindsOf(r), [
    'observed', 'observed', 'observed', 'observed', 'random', 'random', 'random',
  ]);
});

test('★7 技上限 k=6：余 1 格只放随机候选（愿力格整体不参与）', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4, 5, 6]),
    usage: n([11, 12]),
    random: n([51, 52]),
    threat: n([21]),
    extra: n([31]),
    maxSkills: 7,
  });
  assert.deepEqual(kindsOf(r), [
    'observed', 'observed', 'observed', 'observed', 'observed', 'observed', 'random',
  ]);
  assert.equal(r.collapsed.length, 0);
});

test('★7 技上限 k=6 但无随机候选：余格留空（不用参考/愿力填）', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4, 5, 6]),
    usage: n([11, 12]),
    random: [],
    threat: n([21]),
    extra: n([31]),
    maxSkills: 7,
  });
  assert.deepEqual(kindsOf(r), ['observed', 'observed', 'observed', 'observed', 'observed', 'observed']);
});

test('★7 技上限 k=7：7 技全占格（不折叠、无余格）', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4, 5, 6, 7]),
    usage: n([11]),
    random: n([51]),
    threat: n([21]),
    extra: n([31]),
    maxSkills: 7,
  });
  assert.equal(r.slots.length, 7);
  assert.ok(r.slots.every((x) => x.kind === 'observed'));
  assert.equal(r.collapsed.length, 0);
});

test('★7 技上限 k=5：愿力仍不参与（首领化 ⇒ 无愿力强化），余 2 格按渐进补位', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4, 5]),
    usage: n([11, 12]),
    random: [],
    threat: n([21]),
    extra: n([31]),
    maxSkills: 7,
  });
  assert.deepEqual(kindsOf(r), [
    'observed', 'observed', 'observed', 'observed', 'observed', 'usage', 'threat',
  ]);
  assert.equal(r.slots.some((x) => x.kind === 'extra'), false, '7 技精灵不出现愿力格');
});

test('★maxSkills 缺省 = 旧口径的取舍不变（k=4 仍补使用率/威胁）；位置按 ADR-404 G+H', () => {
  const r = composeSkillSlots({
    observed: n([1, 2, 3, 4]),
    usage: n([11, 12]),
    random: [],
    threat: n([21]),
    extra: n([31]),
  });
  assert.deepEqual(kindsOf(r), ['observed', 'observed', 'observed', 'observed', 'extra', 'usage', 'threat']);
});


// ── ADR-364：号位序（协议 f25 槽）──

test('pickLatestSlotPerSkill：同技多条取后者（变形槽逐回合替换、列表追加序）', () => {
  const m = pickLatestSlotPerSkill([
    { skillId: 7000290, slot: 2 },
    { skillId: 7010020, slot: 1 },
    { skillId: 7000290, slot: 3 }, // 过山车本轮 roll 到 3 号位 ⇒ 后者覆盖
  ]);
  assert.equal(m.get(7000290), 3);
  assert.equal(m.get(7010020), 1);
});

test('pickLatestSlotPerSkill：缺槽值/非法 id 不入表（不猜）', () => {
  const m = pickLatestSlotPerSkill([
    { skillId: 7000290, slot: null },
    { skillId: 0, slot: 1 },
    { skillId: 7010020, slot: 2 },
  ]);
  assert.equal(m.has(7000290), false);
  assert.equal(m.has(0), false);
  assert.equal(m.get(7010020), 2);
});

test('sortByProtocolSlots：按槽升序；无槽者保持原相对序排最后（不猜）', () => {
  const items = [
    { id: 'a', slot: 3 as number | undefined },
    { id: 'b', slot: 1 as number | undefined },
    { id: 'c', slot: undefined },
    { id: 'd', slot: 2 as number | undefined },
    { id: 'e', slot: undefined },
  ];
  const out = sortByProtocolSlots(items, (x) => x.slot);
  assert.deepEqual(out.map((x) => x.id), ['b', 'd', 'a', 'c', 'e']);
});
