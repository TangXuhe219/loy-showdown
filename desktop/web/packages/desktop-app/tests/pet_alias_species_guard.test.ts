/**
 * 精灵别名表「物种名不作键」守卫（源文本断言）。
 *
 * 事故（2026-12-14 实机，车 WIN-cand-91aea59）：敌方真身「翠顶夫人」，面板/速度线显示「罗隐」。
 * 根因 = 2026-11-13 一次人工修正（sendCorrect）走了 `setPetNameAlias('翠顶夫人','罗隐')`，
 * 把「物种名→物种名」写进跨局持久别名表（localStorage petNameAliases.v2）。`parseSeedNames`
 * 读 0x3bc 名单时所有名字都过 `resolvePetName`，于是真·翠顶夫人被归一成罗隐。
 *
 * 三条防线（本测试钉死，防重构又拆掉）：
 * 1. `setPetNameAlias`（人工修正路径）补「旧名是图鉴物种名 ⇒ 不登记」守卫（与
 *    `maybeRegisterPetNameAlias` 同口径）；
 * 2. `resolvePetName` 运行时短路：输入本身就是图鉴物种名 ⇒ 原样返回、不查别名表；
 * 3. 图鉴闭集装载完成后自愈：剔除别名表里键是图鉴物种名的存量脏条目并落盘。
 *
 * 为什么用源文本：本模块运行时依赖 Tauri invoke / 浮窗会话，headless 跑不到；与
 * `active_pet_override_guard.test.ts` 同款守卫。行为层面由实机 CDP 验证（见 PR 描述）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const feed = readFileSync(
  new URL('../src/lib/protocolTruthFeed.ts', import.meta.url),
  'utf8',
);

/** 取 `function <name>(` 起到顶格 `}` 止的函数体切片。 */
function bodyOf(name: string): string {
  const start = feed.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `找不到函数 ${name}`);
  const end = feed.indexOf('\n}', start);
  assert.ok(end > start, `函数 ${name} 的结束位置找不到顶格 }`);
  return feed.slice(start, end);
}

test('setPetNameAlias：旧名是图鉴物种名 ⇒ 不登记别名（在写入别名表之前 return）', () => {
  const body = bodyOf('setPetNameAlias');
  const guardAt = body.indexOf('catalogSpeciesNames.has(nameKey(f))');
  const setAt = body.indexOf('petNameAliases.set(f, t)');
  assert.ok(guardAt >= 0, 'setPetNameAlias 必须含图鉴物种名守卫');
  assert.ok(setAt >= 0, 'setPetNameAlias 必须写 petNameAliases');
  assert.ok(guardAt < setAt, '守卫必须在写入别名表之前 return');
  assert.match(body.slice(guardAt, setAt), /return;/, '守卫分支必须 return（拒绝登记）');
  assert.match(body, /别名跳过/, '拒绝登记必须留痕（不静默）');
});

test('resolvePetName：输入是图鉴物种名 ⇒ 原样返回（不查别名表）', () => {
  const body = bodyOf('resolvePetName');
  const guardAt = body.indexOf('catalogSpeciesNames.has(nameKey(clean))');
  const lookupAt = body.indexOf('petNameAliases.get(clean)');
  assert.ok(guardAt >= 0, 'resolvePetName 必须含图鉴物种名短路');
  assert.ok(lookupAt >= 0, 'resolvePetName 必须保留别名查表');
  assert.ok(guardAt < lookupAt, '物种名短路必须在别名查表之前');
  assert.match(body.slice(guardAt, lookupAt), /return clean;/, '命中物种名 ⇒ 原样返回 clean');
});

test('图鉴闭集装载后自愈：剔除键为图鉴物种名的存量脏别名并落盘', () => {
  // 只认「自愈」块：删条目（petNameAliases.delete）+ persistPetNameAliases。
  assert.match(feed, /别名表自愈：剔除脏别名/);
  const healAt = feed.indexOf('别名表自愈：剔除脏别名');
  const around = feed.slice(Math.max(0, healAt - 900), healAt + 400);
  assert.match(around, /catalogSpeciesNames\.has\(nameKey\(k\)\)/, '自愈必须按图鉴物种名闭集判定');
  assert.match(around, /petNameAliases\.delete\(k\)/, '自愈必须删除脏条目');
  assert.match(around, /persistPetNameAliases\(\)/, '自愈后必须落盘');
});

test('maybeRegisterPetNameAlias 既有守卫仍在（旧名为物种名不登记）', () => {
  const body = bodyOf('maybeRegisterPetNameAlias');
  assert.match(body, /catalogSpeciesNames\.has\(nameKey\(oldName\)\)/);
  assert.match(body, /为图鉴物种名 ⇒ 属识别更正而非改名/);
});
