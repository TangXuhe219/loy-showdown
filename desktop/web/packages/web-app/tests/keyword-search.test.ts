/**
 * 多关键词搜索统一口径单测（2026-10-04，用户拍板「都改掉」批次）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/keyword-search.test.ts
 *
 * 背景：技能列表/全局搜索等多处为「AND per 单条记录」语义，输入两个技能名（如「虫蛊 振翅」）
 * 必然 0 结果；且共享 parseKeywords 漏顿号/半角分号（与 Flutter/Android/技能列表页本地实现不一致）。
 * 修复：parseKeywords 分隔符对齐 Flutter（，,;；、空白 + trim + 小写 + 去重）；
 * 新增 filterItems 统一口径（ADR-121 起由 core/search/searchCore 提供）（多词先 AND、全空回退 OR 按命中词数降序）；
 * performGlobalSearch 三分区同口径回退。
 *
 * 覆盖：
 * - parseKeywords：全部分隔符 / 混合分隔 / trim+小写+去重 / 斜杠不分词（文档化行为）/ 空输入。
 * - filterItems：空关键词全量 / 单词 / 多词 AND 命中保序 / AND 全空回退 OR（命中数降序+稳定）/
 *   全部未命中空结果。
 * - performGlobalSearch：**严格交集**（ADR-382；不再 AND 全空自动回退 OR）/ 全未命中空 /
 *   单关键词行为不变；并集模式由 `performGlobalSearchByTerms(..., { loose: true })` 单测覆盖。
 * - 真实种子数据集成断言：skills.json 中「虫蛊 振翅」能同时列出（原用户报告场景）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { parseKeywords, filterItems } from '../src/core/search/searchCore.ts';
import { performGlobalSearch } from '../src/core/globalSearch.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';

// ── parseKeywords：分隔符与归一化 ─────────────────────────────────────────────

test('parseKeywords：空白/全半角逗号/全半角分号/顿号均为分隔符', () => {
  assert.deepEqual(parseKeywords('虫蛊 振翅'), ['虫蛊', '振翅']);
  assert.deepEqual(parseKeywords('虫蛊,振翅'), ['虫蛊', '振翅']);
  assert.deepEqual(parseKeywords('虫蛊，振翅'), ['虫蛊', '振翅']);
  assert.deepEqual(parseKeywords('虫蛊;振翅'), ['虫蛊', '振翅']);
  assert.deepEqual(parseKeywords('虫蛊；振翅'), ['虫蛊', '振翅']);
  // 2026-10-04 修复点：顿号（此前共享版漏掉，与 Android/Flutter 不一致）
  assert.deepEqual(parseKeywords('虫蛊、振翅'), ['虫蛊', '振翅']);
  // 混合分隔符 + 连续分隔符
  assert.deepEqual(parseKeywords(' 虫蛊、振翅, 火羽 ； 圣光'), ['虫蛊', '振翅', '火羽', '圣光']);
});

test('parseKeywords：trim + 小写 + 去重（保序）；空输入与纯分隔符返回空', () => {
  assert.deepEqual(parseKeywords('  Dimo  dimo  '), ['dimo']);
  assert.deepEqual(parseKeywords('虫蛊 虫蛊,虫蛊'), ['虫蛊']);
  assert.deepEqual(parseKeywords(''), []);
  assert.deepEqual(parseKeywords('  ，,、;；  '), []);
});

test('parseKeywords：斜杠不是分隔符（全平台口径一致，整串视为一词）', () => {
  assert.deepEqual(parseKeywords('虫蛊/振翅'), ['虫蛊/振翅']);
});

// ── filterItems：统一多词语义（先 AND、全空回退 OR） ─────────────────────

interface Item {
  name: string;
  desc: string;
}
const ITEMS: Item[] = [
  { name: '虫蛊', desc: '虫系攻击' },
  { name: '振翅', desc: '提升速度' },
  { name: '火羽', desc: '虫蛊联动火系攻击' }, // 命中「虫蛊」+「火」类词的场景位
  { name: '风墙', desc: '防御' },
];
// 统一搜索核心（ADR-121）：字段按优先级给出，匹配/归一化/拼音口径由核心决定
const fieldsOf = (item: Item) => [item.name, item.desc];

test('filterItems：空关键词返回全量（保原序）', () => {
  assert.deepEqual(filterItems(ITEMS, '', fieldsOf), ITEMS);
});

test('filterItems：单关键词等价命中过滤（保原序）', () => {
  assert.deepEqual(filterItems(ITEMS, '虫蛊', fieldsOf), [
    { name: '虫蛊', desc: '虫系攻击' },
    { name: '火羽', desc: '虫蛊联动火系攻击' },
  ]);
});

test('filterItems：多词 AND 有命中时仅返回全命中项（保原序，不回退）', () => {
  // 「虫蛊 + 攻击」：虫蛊（名+描述）与火羽（描述）同时含两词 → AND 命中且保原序；
  // 振翅两词皆未命中被排除（不回退 OR）
  assert.deepEqual(filterItems(ITEMS, '虫蛊 攻击', fieldsOf), [
    { name: '虫蛊', desc: '虫系攻击' },
    { name: '火羽', desc: '虫蛊联动火系攻击' },
  ]);
});

test('filterItems：多词 AND 全空回退 OR，按命中词数降序、同数稳定保序', () => {
  // 「虫蛊 振翅」：无单条同时含两词 → 回退 OR；两词各命中 1 条、按命中数同为 1 保持原序
  assert.deepEqual(filterItems(ITEMS, '虫蛊 振翅', fieldsOf), [
    { name: '虫蛊', desc: '虫系攻击' },
    { name: '振翅', desc: '提升速度' },
    { name: '火羽', desc: '虫蛊联动火系攻击' },
  ]);
  // 「虫蛊 振翅 攻击」：虫蛊（名+描述）与火羽（描述）各命中 2 词并列最前（稳定保序），振翅 1 词随后
  assert.deepEqual(filterItems(ITEMS, '虫蛊 振翅 攻击', fieldsOf), [
    { name: '虫蛊', desc: '虫系攻击' },
    { name: '火羽', desc: '虫蛊联动火系攻击' },
    { name: '振翅', desc: '提升速度' },
  ]);
});

test('filterItems：多词全部未命中返回空', () => {
  assert.deepEqual(filterItems(ITEMS, '月光 星辉', fieldsOf), []);
});

// ── performGlobalSearch：严格交集（ADR-382） ─────────────────────────────

/** 最小技能夹具（performGlobalSearch 仅消费 name/description，其余字段不参与） */
const fakeSkill = (id: number, name: string, description: string) =>
  ({ id, name, description }) as unknown as SkillEntry;

const SKILLS = [
  fakeSkill(1, '虫蛊', '使敌方中虫毒'),
  fakeSkill(2, '振翅', '提升自身速度'),
  fakeSkill(3, '烈焰拳', '火系物理攻击，附带虫蛊灼烧印记'),
];

test('performGlobalSearch：严格交集——无单条全命中即空（不再自动回退 OR）', () => {
  const res = performGlobalSearch('虫蛊 振翅', [], SKILLS);
  // ADR-382：自动 OR 回退已移除（会让同一查询在不同分区语义漂移）；
  // 需要并集时由调用方显式传 loose。此处无任何技能同时含两词 → 三分区全空。
  assert.equal(res.skills.length, 0);
  assert.equal(res.pets.length, 0);
  assert.equal(res.traits.length, 0);
});

test('performGlobalSearch：AND 有命中不回退（仅全命中项）', () => {
  // 「虫蛊 攻击」：仅烈焰拳描述同时含两词
  const res = performGlobalSearch('虫蛊 攻击', [], SKILLS);
  assert.deepEqual(
    res.skills.map((s) => s.name),
    ['烈焰拳'],
  );
});

test('performGlobalSearch：全部未命中返回三空分区；单关键词行为不变', () => {
  const none = performGlobalSearch('月光 星辉', [], SKILLS);
  assert.equal(none.skills.length, 0);
  const single = performGlobalSearch('振翅', [], SKILLS);
  assert.deepEqual(
    single.skills.map((s) => s.name),
    ['振翅'],
  );
});

// ── 真实种子数据集成：原用户报告场景（虫蛊/振翅 均为技能名） ──────────────────

test('集成：真实技能目录「虫蛊 振翅」多词搜索能同时列出（用户报告场景回归锁）', () => {
  const file = path.resolve(import.meta.dirname, '../public/data/skills.json');
  const raw = (JSON.parse(readFileSync(file, 'utf8')) as { skills: Array<{ name: string; description?: string }> })
    .skills;
  const list = filterItems(
    raw.map((s) => ({ name: s.name, desc: s.description ?? '' })),
    '虫蛊 振翅',
    (s) => [s.name, s.desc],
  );
  const names = list.map((s) => s.name);
  // AND 必空（无单条同时含两名）→ OR 回退生效：两名的条目都能列出。
  // 注：图鉴存在「7130330 错标虫蛊实为振翅」数据债（DBT-DATA-021，债务修正后条数会变），
  // 故只断言两个名字各自可命中，不断言具体条数。
  assert.ok(names.includes('虫蛊'), `虫蛊应命中，实际：${names.join(',')}`);
  assert.ok(names.includes('振翅'), `振翅应命中，实际：${names.join(',')}`);
});
