/**
 * content-render 双端 parity 对拍（TS 侧，ADR-191 Phase 1/3）。
 *
 * 与 Rust 侧 core/content-render/tests/parity_test.rs 消费同一份共享 fixtures：
 *   core/content-render/fixtures/cases.json （双端真相源，禁止单侧改 expected）
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/content-render-parity.test.ts
 * （npm test 全量亦覆盖）
 *
 * 分工语义：
 * - delta_cases：deltaToHtml 直接对拍（content 为对象/数组/字符串，均为 normalizeOps
 *   同一入参面）；
 * - plain_text_cases：deltaToPlainText 对拍（字符串入参内部 JSON.parse）；
 * - article_cases：Rust `render_article_html`（battle-server SSR 唯一入口）的参考
 *   语义 = 服务端 detect_delta_content_json 判定（isDelta）→ deltaToHtml，
 *   否则纯文本 pre-wrap 兜底（对齐 ArticleDetailPage 纯文本渲染路径）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { deltaToHtml, deltaToPlainText } from '../src/utils/deltaToHtml.ts';

type DeltaCase = { name: string; content: unknown; expected_html: string };
type PlainCase = { name: string; content: unknown; expected: string };
type Cases = {
  delta_cases: DeltaCase[];
  plain_text_cases: PlainCase[];
  article_cases: DeltaCase[];
};

const CASES_URL = new URL('../../../../../core/content-render/fixtures/cases.json', import.meta.url);
const cases: Cases = JSON.parse(readFileSync(CASES_URL, 'utf8'));

/** React 文本节点等价转义（对齐 deltaToHtml.escapeHtml：仅 & < >）。 */
function escapeHtmlEquivalent(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** 服务端 detect_delta_content_json 等价（SSR 判定 Delta 与否的契约，articles.rs）。 */
function isDelta(content: string): boolean {
  const t = content.trimStart();
  if (!t.startsWith('{') && !t.startsWith('[')) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return false;
  }
  if (Array.isArray(parsed)) return true;
  if (parsed && typeof parsed === 'object') {
    return Array.isArray((parsed as Record<string, unknown>)['ops']);
  }
  return false;
}

test('fixtures: delta_cases 与 TS 实现一致（Rust 镜像消费同一份 expected）', () => {
  assert.ok(cases.delta_cases.length >= 20, '共享 fixtures 数量异常（疑似文件被截断）');
  for (const c of cases.delta_cases) {
    assert.equal(deltaToHtml(c.content), c.expected_html, `delta_cases[${c.name}]`);
  }
});

test('fixtures: plain_text_cases 与 TS 实现一致', () => {
  assert.ok(cases.plain_text_cases.length >= 2);
  for (const c of cases.plain_text_cases) {
    assert.equal(deltaToPlainText(c.content), c.expected, `plain_text_cases[${c.name}]`);
  }
});

test('fixtures: article_cases —— SSR render_article_html 参考语义（detect → delta / pre-wrap）', () => {
  assert.ok(cases.article_cases.length >= 5);
  for (const c of cases.article_cases) {
    assert.equal(typeof c.content, 'string', `article_cases[${c.name}].content 必须为字符串`);
    const content = c.content as string;
    const actual = isDelta(content)
      ? deltaToHtml(content)
      : `<div style="white-space:pre-wrap">${escapeHtmlEquivalent(content)}</div>`;
    assert.equal(actual, c.expected_html, `article_cases[${c.name}]`);
  }
});
