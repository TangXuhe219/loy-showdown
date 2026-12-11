/**
 * ADR-463 S3 Web 纯函数单测（标签分段 / 引用卡状态 / family 解析 / 贡献表单反馈）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/dexTags.test.ts
 *
 * 覆盖口径：
 * - source 分段：跨段同一 id **不去重**（S2 有意），段内重复按 id 去重；
 * - 引用卡：空态 / 单条 / 原评论区多条（含回复）仍只渲染服务端选出的那一条 / hidden；
 * - 代表精灵 → familyId 解析（解析不到 = null，不显示引用）；
 * - 四格表单：matched / duplicate / candidate / 400 / 401 / 403 / 429 文案映射；
 * - 词表自动补全：facet + applies_to 过滤、别名命中、前缀优先、limit。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  filterVocabAutocomplete,
  groupTagsBySource,
  petTargetId,
  quoteDisplayState,
  resolveRepFamilyTargetId,
  skillTargetId,
  suggestErrorFeedback,
  suggestSuccessFeedback,
  type RepFamilyLike,
} from '../src/lib/dexTags.ts';

function tag(id: string, source: string, name = id) {
  return { id, name, facet: 'role', source, confidence: null, support: null, vocab_version: 1 };
}

test('source 分段：跨段同一 id 保留两条，段内按 id 去重，顺序 auto→derived→community', () => {
  const groups = groupTagsBySource([
    tag('heal', 'community', '治疗'),
    tag('heal', 'auto', '治疗'),
    tag('heal', 'auto', '治疗'), // 同源重复 → 段内去重
    tag('tank', 'community', '坦克'),
    tag('weird', 'other', '其他'),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.source, g.tags.map((t) => t.id)]),
    [
      ['auto', ['heal']],
      ['community', ['heal', 'tank']],
      ['other', ['weird']],
    ],
    'auto 与 community 的 heal 各自保留（不按 id 跨段去重）',
  );
});

test('source 分段：空数组 → 空段；未知来源按字典序追加在已知来源之后', () => {
  assert.deepEqual(groupTagsBySource([]), []);
  const groups = groupTagsBySource([tag('a', 'zzz'), tag('b', 'aaa'), tag('c', 'community')]);
  assert.deepEqual(
    groups.map((g) => g.source),
    ['community', 'aaa', 'zzz'],
  );
});

test('引用卡状态：空 / hidden / 单条 / 多条（服务端已选一条）', () => {
  // 空：显示「暂无评论，来写第一条」
  assert.equal(quoteDisplayState({ loading: false, hasComment: false }), 'empty');
  // 特性评级页：解析到 family 但无达标引用 → 不渲染
  assert.equal(quoteDisplayState({ loading: false, hasComment: false, hideWhenEmpty: true }), 'hidden');
  // loading 优先，不闪空态
  assert.equal(quoteDisplayState({ loading: true, hasComment: false }), 'loading');
  // 单条
  assert.equal(quoteDisplayState({ loading: false, hasComment: true }), 'quote');
  // 原评论区有多条/带回复：top-comment 只返回一条，卡片仍只渲染该条
  const multiThread = {
    id: 'c1',
    content: '主楼',
    replies: [{ id: 'c2', content: '回复' }, { id: 'c3', content: '另一条回复' }],
  };
  assert.equal(
    quoteDisplayState({ loading: false, hasComment: Boolean(multiThread) }),
    'quote',
    '引用选择在服务端（S2 已测窗口/最低赞/tie-break），Web 不按条数再选一次',
  );
});

test('target 键：pet=familyId（空则 pokedexNo），skill=skillUid（空则 gameSkillId）', () => {
  assert.equal(petTargetId('family_41', 41), 'family_41');
  assert.equal(petTargetId('', 41), '41');
  assert.equal(petTargetId(null, null), '');
  assert.equal(skillTargetId('5bc4dc322b6652c6', 7000090), '5bc4dc322b6652c6');
  assert.equal(skillTargetId('  ', 7000090), '7000090');
  assert.equal(skillTargetId(undefined, undefined), '');
});

test('代表精灵 → familyId：命中形态 / 形态不匹配 / familyId 缺失回退 pokedexNo', () => {
  const catalog: RepFamilyLike[] = [
    {
      familyId: 'family_41',
      mainForm: { pokedexNo: 41 },
      forms: [
        { petName: '花衣蝶', formName: '默认形态' },
        { petName: '花衣蝶', formName: '首领形态' },
      ],
    },
    {
      familyId: '',
      mainForm: { pokedexNo: 99 },
      forms: [{ petName: '无家族', formName: null }],
    },
  ];
  assert.equal(
    resolveRepFamilyTargetId({ pet_name: '花衣蝶', form_name: '首领形态' }, catalog),
    'family_41',
  );
  assert.equal(
    resolveRepFamilyTargetId({ pet_name: '花衣蝶', form_name: '不存在的形态' }, catalog),
    null,
    '形态名不匹配 → 解析不到，不显示引用',
  );
  assert.equal(resolveRepFamilyTargetId({ pet_name: '不存在', form_name: null }, catalog), null);
  assert.equal(resolveRepFamilyTargetId({ pet_name: '无家族', form_name: null }, catalog), '99');
  assert.equal(resolveRepFamilyTargetId(null, catalog), null);
});

test('贡献表单反馈：matched / duplicate / candidate', () => {
  assert.deepEqual(
    suggestSuccessFeedback({ result: 'matched', tag_id: 'heal', duplicate: false, remaining_today: 19 }),
    { kind: 'ok', messageKey: 'dex_tag_submitted_matched', params: { count: 19 } },
  );
  assert.equal(
    suggestSuccessFeedback({ result: 'matched', tag_id: 'heal', duplicate: true, remaining_today: 18 }).messageKey,
    'dex_tag_submitted_duplicate',
  );
  const candidate = suggestSuccessFeedback({ result: 'candidate', candidate_id: 'c1', remaining_today: 17 });
  assert.equal(candidate.messageKey, 'dex_tag_submitted_candidate');
  assert.equal(candidate.kind === 'ok' && candidate.warn, true, '候选池是待审核，不当成功绿字');
});

test('贡献表单错误：400 / 401 / 403 / 429 / 其他', () => {
  assert.equal(suggestErrorFeedback(400).messageKey, 'dex_tag_error_invalid');
  assert.equal(suggestErrorFeedback(401).messageKey, 'dex_tag_error_auth');
  assert.equal(suggestErrorFeedback(403).messageKey, 'dex_tag_error_forbidden');
  assert.equal(suggestErrorFeedback(429).messageKey, 'dex_tag_error_quota');
  assert.equal(suggestErrorFeedback(500).messageKey, 'dex_tag_error_generic');
  assert.equal(suggestErrorFeedback(null).messageKey, 'dex_tag_error_generic');
});

test('词表自动补全：facet/applies_to 过滤 + 别名命中 + 前缀优先 + limit', () => {
  const vocab = [
    { id: 'heal', name: '治疗', facet: 'effect', applies_to: 'both', aliases: ['奶', '回血'] },
    { id: 'tank', name: '坦克', facet: 'role', applies_to: 'both', aliases: ['肉盾'] },
    { id: 'opener', name: '开团手', facet: 'role', applies_to: 'both', aliases: [] },
    { id: 'skill_only', name: '先制', facet: 'role', applies_to: 'skill', aliases: ['抢先'] },
  ];
  // facet 精确过滤：role 不返回 effect 词条
  assert.deepEqual(
    filterVocabAutocomplete(vocab, { facet: 'role', targetType: 'pet', query: '坦' }).map((e) => e.id),
    ['tank'],
  );
  // applies_to：skill-only 词条不可挂 pet
  assert.deepEqual(filterVocabAutocomplete(vocab, { facet: 'role', targetType: 'pet', query: '先' }), []);
  assert.deepEqual(
    filterVocabAutocomplete(vocab, { facet: 'role', targetType: 'skill', query: '先' }).map((e) => e.id),
    ['skill_only'],
  );
  // 别名命中
  assert.deepEqual(
    filterVocabAutocomplete(vocab, { facet: 'role', targetType: 'pet', query: '肉' }).map((e) => e.id),
    ['tank'],
  );
  // 前缀优先：查「开」→ opener；名称更短的优先
  assert.deepEqual(
    filterVocabAutocomplete(vocab, { facet: 'role', targetType: 'pet', query: '开' }).map((e) => e.id),
    ['opener'],
  );
  // 空查询不塞全量
  assert.deepEqual(filterVocabAutocomplete(vocab, { facet: 'role', targetType: 'pet', query: '  ' }), []);
  // limit
  assert.equal(
    filterVocabAutocomplete(vocab, { facet: 'role', targetType: 'pet', query: '手', limit: 1 }).length,
    1,
  );
});

test('i18n：ADR-463 S3 文案 zh/en 全键且键集完全一致', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const read = (name: string): Record<string, unknown> =>
    JSON.parse(readFileSync(path.join(root, 'src/i18n/locales', name), 'utf8')) as Record<string, unknown>;
  const zh = read('zh-CN.json');
  const en = read('en-US.json');
  assert.deepEqual(
    Object.keys(en).sort(),
    Object.keys(zh).sort(),
    'zh/en 键集必须一致（缺失键在英文下会回落中文）',
  );
  const s3Keys = [
    'dex_quote_loading',
    'dex_quote_load_failed',
    'dex_quote_empty',
    'dex_quote_view_all',
    'dex_quote_likes',
    'dex_comments_page_title',
    'dex_comments_back',
    'dex_comments_all',
    'dex_comments_quote_fixed',
    'dex_comments_invalid_target',
    'dex_tag_section_title',
    'dex_tag_target_section',
    'dex_tag_trait_section',
    'dex_tag_source_auto',
    'dex_tag_source_derived',
    'dex_tag_source_community',
    'dex_tag_loading',
    'dex_tag_empty',
    'dex_tag_vocab_missing',
    'dex_tag_vocab_load_failed',
    'dex_tag_vocab_loading',
    'dex_tag_vocab_version',
    'dex_tag_vocab_suggestions',
    'dex_tag_contribute',
    'dex_tag_login_required',
    'dex_tag_dialog_title',
    'dex_tag_dialog_hint',
    'dex_tag_target_pet',
    'dex_tag_target_skill',
    'dex_tag_facet_role',
    'dex_tag_facet_role_hint',
    'dex_tag_facet_trigger',
    'dex_tag_facet_trigger_hint',
    'dex_tag_facet_pairing',
    'dex_tag_facet_pairing_hint',
    'dex_tag_facet_counter',
    'dex_tag_facet_counter_hint',
    'dex_tag_input_placeholder',
    'dex_tag_submit',
    'dex_tag_submitted_matched',
    'dex_tag_submitted_duplicate',
    'dex_tag_submitted_candidate',
    'dex_tag_error_empty',
    'dex_tag_error_invalid',
    'dex_tag_error_quota',
    'dex_tag_error_auth',
    'dex_tag_error_forbidden',
    'dex_tag_error_generic',
    'dex_tag_chip_aria',
    'dex_tag_support_count',
  ];
  for (const key of s3Keys) {
    assert.ok(key in zh, `zh 缺键 ${key}`);
    assert.ok(key in en, `en 缺键 ${key}`);
  }
});
