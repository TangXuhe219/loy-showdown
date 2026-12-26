/**
 * 多形态同名（4×卡瓦重 / 4×化蝶，CORR-RECOG-003）按名折叠回归守卫（2026-12-26）。
 *
 * 背景：协议是形态级的（结算帧 f12 conf_id / 开局帧 f21 conf 均为 form 级 id），
 * 但消费层多处按「名字」建单值映射/去重，同名不同形态互相覆盖 ⇒ 形态固定不下来。
 * 本守卫锁住四处修口（protocolTruthFeed 顶层有无扩展名相对导入，plain node --test
 * 不能直接 import —— 沿用 battle_truth_fixes_20261223 的「源文本守卫」口径；
 * 行为侧 starter_slots.test.ts 覆盖纯函数 mergeSeamNamesBySlot）：
 *
 * 1. getProtocolLineupForms：同名 >1 次 ⇒ 跳过 formByName（按名不可定形态）；
 * 2. build() 装配：rows 按名 find 多命中 ⇒ 不入 formByName；
 * 3. noteStarterCorrection 重名闸：(名, 形态) 形态级键（形态缺席退化为纯名 = 旧行为）；
 * 4. mergeSeamNamesBySlot：不得再出现按名去重（seen.has）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const feed = readFileSync(new URL('../src/lib/protocolTruthFeed.ts', import.meta.url), 'utf8');
const slots = readFileSync(new URL('../src/lib/starterSlots.ts', import.meta.url), 'utf8');

test('getProtocolLineupForms：同名多形态跳过 byName（歧义守卫在函数体内）', () => {
  const fnStart = feed.indexOf('export function getProtocolLineupForms(');
  assert.ok(fnStart >= 0, '找不到 getProtocolLineupForms');
  const fnBody = feed.slice(fnStart, fnStart + 4200);
  // 形态级判据：本侧名单同名计数 >1 ⇒ 按名不可定形态。
  assert.match(fnBody, /nameCount\.get\(n\)\s*\?\?\s*0\) > 1/, '必须按本侧名单同名计数判歧义');
  // 歧义分支不得回落 byName（单值表），只允许逐槽 creature 源或留空。
  assert.match(
    fnBody,
    /if \(fromEnter\) return fromEnter;[\s\S]*?if \(n && \(nameCount\.get\(n\)[\s\S]*?return fromCreatureAmb;/,
    '歧义分支必须走逐槽 creature 源并留痕',
  );
  // 唯一名保留旧优先级（byName 先于 creature，ADR-114 P3 不回退）。
  assert.match(fnBody, /return byName\[n\] \|\| creatureFormName\(creatureAt\(i\)\) \|\| '';/, '唯一名路径必须保留 byName 优先');
});

test('两处 formByName 装配：同名多形态歧义一律不入表（不猜、不覆盖）', () => {
  const marker = 'const formByName: Record<string, string> = {};';
  const first = feed.indexOf(marker);
  assert.ok(first >= 0, '找不到 formByName 装配点');
  const second = feed.indexOf(marker, first + 1);
  assert.ok(second >= 0, '应有两处 formByName 装配（快照侧 + build() 侧）');

  // 装配点①（快照/base 侧）：同索引配对正确但按名入表覆盖 ⇒ 同名 >1 不入表。
  const site1 = feed.slice(first, first + 1200);
  assert.match(site1, /rosterNameCount\.get\(n\) \?\? 0\) === 1\) formByName\[n\] = f;/, '①必须按本侧名单同名计数守卫');

  // 装配点②（build() 侧）：rows 按名 find 多命中/名单同名多槽 ⇒ 留空。
  const site2 = feed.slice(second, second + 1600);
  assert.match(site2, /const rowHits = rows\.filter\(\(r\) => r\.name === n\)/, '②必须先数同名行命中');
  assert.match(
    site2,
    /const ambiguous = rowHits\.length > 1 \|\| \(nameCount\.get\(n\) \?\? 0\) > 1;/,
    '②歧义判据 = 同名行 >1 或名单同名 >1',
  );
  assert.match(site2, /const f = ambiguous \? '' : /, '②歧义必须留空（L1-019 不猜），不得取首个命中');
  assert.ok(!/rows\.find\(\(r\) => r\.name === n\)\?\.form/.test(feed), '禁止恢复 rows.find 按名取首个形态');
});

test('noteStarterCorrection 重名闸：(名, 形态) 形态级键（4×卡瓦重 不整份拒收）', () => {
  const fnStart = feed.indexOf('export function noteStarterCorrection(');
  assert.ok(fnStart >= 0, '找不到 noteStarterCorrection');
  const body = feed.slice(fnStart, fnStart + 3600);
  assert.match(body, /const form = \(forms \?\? \[\]\)\[i\]\?\.trim\(\) \?\? '';/, '重名键必须取逐槽形态');
  assert.match(
    body,
    /const k = `\$\{nameKey\(resolvePetNameForSide\(n, side\)\)\}\|\$\{form\}`;/,
    '重名键必须是 名|形态 复合键',
  );
  // 键含形态 ⇒ 形态缺席（form=''）时与纯名键逐字节一致 —— 旧错位判据不放松。
  assert.ok(!/for \(const n of nonEmpty\)/.test(body), '禁止回到只遍历名字的旧闸');
});

test('mergeSeamNamesBySlot：不得按名去重（CORR-RECOG-003 禁 pet_name 折叠）', () => {
  const fnStart = slots.indexOf('export function mergeSeamNamesBySlot(');
  assert.ok(fnStart >= 0, '找不到 mergeSeamNamesBySlot');
  const body = slots.slice(fnStart, slots.indexOf('\n}', fnStart));
  assert.ok(!/seen\.has\(/.test(body), '禁止按名 seen 去重（多形态同名会丢槽）');
  assert.ok(!/const seen = new Set/.test(body), '禁止重建名字去重集合');
  assert.match(body, /if \(res\[i\]\) continue;/, '只补空槽（同 petId 结构防复制）必须保留');
});
