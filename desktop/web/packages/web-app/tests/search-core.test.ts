/**
 * 统一搜索核心（SearchCore）单测（ADR-121）。
 *
 * 两部分：
 * 1. **契约向量**：`search-contract-vectors.generated.ts` 由 `tools/gen_search_assets.mjs` 与
 *    Android `SearchCoreTest` 共用同一份数据，任一端算法漂移即红（L1-016 防分叉）；
 * 2. **真实表断言**：用生产拼音表 / 繁简表（非注入小表）验证端到端行为
 *    （多音字、'ü'、零宽、全角、繁体折叠），并覆盖 rankItems / filterItems 口径。
 *
 * ✅ 符合 L2-004（纯逻辑，可脱离平台独立单测）
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { SEARCH_CONTRACT_VECTORS } from './search-contract-vectors.generated';
import {
  clearSearchCache,
  filterItems,
  foldTradChar,
  matchAnyField,
  matchField,
  matchLevel,
  normalizeText,
  parseKeywords,
  pinyinMatch,
  rankItems,
  scoreItem,
  type FoldFn,
  type FieldInput,
} from '../src/core/search/searchCore';

/** 向量 `fold` 字段 → FoldFn（缺省 = 真实繁简表） */
function foldFrom(map?: Record<string, string>): FoldFn {
  if (!map) return foldTradChar;
  return (ch) => map[ch] ?? ch;
}

test('契约向量 · normalizeText', () => {
  for (const c of SEARCH_CONTRACT_VECTORS.normalize) {
    assert.equal(
      normalizeText(c.in, foldFrom((c as { fold?: Record<string, string> }).fold)),
      c.out,
      `normalize(${JSON.stringify(c.in)})`,
    );
  }
});

test('契约向量 · parseKeywords', () => {
  for (const c of SEARCH_CONTRACT_VECTORS.parseKeywords) {
    assert.deepEqual(parseKeywords(c.query), [...c.out], `parseKeywords(${JSON.stringify(c.query)})`);
  }
});

test('契约向量 · matchField', () => {
  for (const c of SEARCH_CONTRACT_VECTORS.matchField) {
    const fold = foldFrom((c as { fold?: Record<string, string> }).fold);
    // 注入式折叠：向量用例以 fold 参数驱动 normalizeText（matchField 走真实表，
    // 故仅当用例未注入 fold 时可直接断言）
    if (!(c as { fold?: object }).fold) {
      assert.equal(matchField(c.field, c.keyword), c.match, `matchField(${c.field}, ${c.keyword})`);
    } else {
      const field = normalizeText(c.field, fold);
      const keyword = normalizeText(c.keyword, fold);
      if (c.match) {
        assert.ok(matchField(field, keyword), `注入折叠后 matchField(${c.field}, ${c.keyword})`);
      } else {
        assert.equal(matchField(field, keyword), false);
      }
    }
  }
});

test('契约向量 · filterItems', () => {
  for (const c of SEARCH_CONTRACT_VECTORS.filter) {
    const items = c.items as ReadonlyArray<{ id: string; fields: FieldInput[] }>;
    const got = filterItems(items, c.query, (it) => it.fields).map((it) => it.id);
    assert.deepEqual(got, [...c.expect], c.name);
  }
});

test('契约向量 · rankItems', () => {
  for (const c of SEARCH_CONTRACT_VECTORS.rank) {
    const items = c.fields as ReadonlyArray<{ id: string; fields: Array<[string, number]> }>;
    const got = rankItems(items, c.query, (it) => it.fields).map((h) => h.item.id);
    assert.deepEqual(got, [...c.expectOrder], c.name);
  }
});

test('真实表 · 多音字任一读音可命中（zhang 命中「长耳兔」）', () => {
  assert.equal(matchField('长耳兔', 'chang'), true);
  assert.equal(matchField('长耳兔', 'zhang'), true);
  assert.equal(pinyinMatch('长耳兔', 'z'), true);
  assert.equal(pinyinMatch('长耳兔', 'q'), false);
});

test("真实表 · 'ü' 折叠为 v（nü/nv 均命中女娲）", () => {
  assert.equal(matchField('女娲', 'nvwa'), true);
  assert.equal(matchField('女娲', 'nüwa'), true);
  assert.equal(matchField('女娲', 'NÜWA'), true);
});

test('真实表 · 繁体折叠（表源自 Rust 唯一真相源）', () => {
  assert.equal(normalizeText('無敵戰神DQ'), '无敌战神dq');
  assert.equal(matchField('无敌战神', '無敵'), true);
  assert.equal(matchField('無敵戰神', 'wudi'), true);
});

test('真实表 · 零宽/全角/空白归一（脏名 S05）', () => {
  const dirty = '霹雳\u200B迪迪';
  assert.equal(normalizeText(dirty), '霹雳迪迪');
  assert.equal(matchField(dirty, '霹雳迪迪'), true);
  assert.equal(matchField(dirty, 'pilididi'), true);
  assert.equal(matchField('火 龙', '火龙'), true);
  assert.equal(matchField('Full－Width', 'full-width'), true);
  assert.equal(matchField('火龍', '火龙'), true);
  assert.equal(matchField('火龙', '火龍'), true);
});

test('拼音行走 · 末音节半截与首字母链', () => {
  assert.equal(matchField('火龙', 'huolo'), true);
  assert.equal(matchField('火龙', 'hl'), true);
  assert.equal(matchField('超级火龙', 'huolong'), true);
  assert.equal(matchField('火龙', 'ong'), false); // 音节中间片段不再命中（ADR-121 取舍）
  assert.equal(matchField('火龙', 'hua'), false);
});

test('matchLevel 分级 + scoreItem AND/OR', () => {
  assert.equal(matchLevel('火龙', '火龙'), 0);
  assert.equal(matchLevel('火龙果', '火龙'), 1);
  assert.equal(matchLevel('超级火龙', '火龙'), 2);
  assert.equal(matchLevel('火龙', 'hl'), 2);
  assert.equal(matchLevel('火龙', '水'), null);

  const kw = parseKeywords('火龙 水');
  assert.equal(scoreItem([['火龙', 0]], kw, 'and'), null);
  const or = scoreItem([['火龙', 0]], kw, 'or');
  assert.equal(or?.matchedCount, 1);
  assert.deepEqual(or?.matchedKeywords, ['火龙']);
});

test('filterItems 空查询返回原引用（React 记忆化友好）', () => {
  const items = [{ id: 'a', fields: ['火龙'] }];
  assert.equal(filterItems(items, '   ', (it) => it.fields), items);
  assert.equal(filterItems(items, ',，;；、', (it) => it.fields), items);
});

test('matchAnyField 缺席字段容错', () => {
  assert.equal(matchAnyField([null, undefined, '火龙'], 'hl'), true);
  assert.equal(matchAnyField([null, undefined], 'hl'), false);
});

test('缓存清理后行为不变（幂等）', () => {
  assert.equal(matchField('火龙', 'hl'), true);
  clearSearchCache();
  assert.equal(matchField('火龙', 'hl'), true);
});
