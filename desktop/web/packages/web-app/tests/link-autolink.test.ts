/**
 * 裸 URL 自动链接化（autolink）+ B 站链接标题水合单测（2026-11-21）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/link-autolink.test.ts
 *
 * 覆盖：
 * - inlineMarkdown：裸 http/https URL → link token（含中文紧贴、尾部标点剥离、显式链接/code 不二次切分）；
 * - mdToDelta → deltaToHtml：作者粘贴 B 站链接 → Delta link 属性 → <a> 渲染；
 * - deltaToMarkdown round-trip：裸 URL link 还原为裸 URL（不退化为 [url](url)）；
 * - linkPreviewHydrate.isBilibiliVideoUrl：白名单口径与服务端一致（假域名拒绝）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseInlineMarkdown } from '../src/utils/inlineMarkdown.ts';
import { mdToDelta } from '../src/utils/mdToDelta.ts';
import { deltaToHtml } from '../src/utils/deltaToHtml.ts';
import { deltaToMarkdown } from '../src/utils/deltaToMarkdown.ts';
import { isBilibiliVideoUrl } from '../src/utils/linkPreviewHydrate.ts';

// ================= inlineMarkdown：裸 URL =================

test('裸 B 站链接 → link token（文本 = URL 本身）', () => {
  const tokens = parseInlineMarkdown('看看 https://www.bilibili.com/video/BV1xx411c7mD 这个');
  const link = tokens.find((t) => t.kind === 'link');
  assert.ok(link);
  assert.equal(link.text, 'https://www.bilibili.com/video/BV1xx411c7mD');
  assert.equal(link.url, 'https://www.bilibili.com/video/BV1xx411c7mD');
});

test('中文紧贴 URL 时 URL 在非 ASCII 字符处断开', () => {
  const tokens = parseInlineMarkdown('参考https://b23.tv/abCd123这个短链');
  const link = tokens.find((t) => t.kind === 'link');
  assert.ok(link);
  assert.equal(link.url, 'https://b23.tv/abCd123');
  const texts = tokens.filter((t) => t.kind === 'text').map((t) => t.text).join('');
  assert.equal(texts, '参考这个短链');
});

test('尾部中文句读剥离回文本（URL 本体不含标点）', () => {
  const tokens = parseInlineMarkdown('地址：https://example.com/a。');
  const link = tokens.find((t) => t.kind === 'link');
  assert.ok(link);
  assert.equal(link.url, 'https://example.com/a');
});

test('行内 code 与显式链接不二次切分', () => {
  const codeTokens = parseInlineMarkdown('`https://example.com/x`');
  assert.equal(codeTokens.filter((t) => t.kind === 'link').length, 0);
  const explicit = parseInlineMarkdown('[看这里](https://example.com/x)');
  const links = explicit.filter((t) => t.kind === 'link');
  assert.equal(links.length, 1);
  assert.equal(links[0].text, '看这里');
});

test('非 http(s) 协议不自动链接化', () => {
  for (const raw of ['ftp://a.com/x', 'file:///etc/passwd', 'javascript:alert(1)']) {
    const tokens = parseInlineMarkdown(raw);
    assert.equal(tokens.filter((t) => t.kind === 'link').length, 0, raw);
  }
});

// ================= 全链路：mdToDelta → deltaToHtml =================

test('粘贴 B 站链接 → Delta link 属性 → 渲染 <a>（蓝字下划线靠 CSS）', () => {
  const delta = mdToDelta('视频讲解 https://www.bilibili.com/video/BV1xx411c7mD');
  const linkOp = delta.ops.find((op) => typeof op.insert === 'string' && (op.attributes as Record<string, unknown> | undefined)?.['link']);
  assert.ok(linkOp, '应产出一枚带 link 属性的 op');
  assert.equal((linkOp!.attributes as Record<string, unknown>)['link'], 'https://www.bilibili.com/video/BV1xx411c7mD');
  const html = deltaToHtml(delta);
  assert.match(html, /<a href="https:\/\/www\.bilibili\.com\/video\/BV1xx411c7mD" target="_blank" rel="noopener noreferrer">/);
});

test('round-trip：裸 URL 经 delta 还原仍为裸 URL（不退化为 [url](url)）', () => {
  const src = '看 https://www.bilibili.com/video/BV1xx411c7mD';
  const round = deltaToMarkdown(mdToDelta(src));
  assert.ok(round.includes('https://www.bilibili.com/video/BV1xx411c7mD'));
  assert.ok(!round.includes('](https://www.bilibili.com/video/BV1xx411c7mD)'), '裸 URL 不应被包裹成显式链接');
});

test('显式 [文本](url) 的 round-trip 保持显式语法', () => {
  const round = deltaToMarkdown(mdToDelta('[看这里](https://example.com/x)'));
  assert.ok(round.includes('[看这里](https://example.com/x)'));
});

// ================= 前端 B 站判定（与服务端白名单同口径） =================

test('B 站视频链接判定：主域/移动域/BV/av 通过', () => {
  assert.ok(isBilibiliVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD'));
  assert.ok(isBilibiliVideoUrl('https://m.bilibili.com/video/BV1xx411c7mD'));
  assert.ok(isBilibiliVideoUrl('https://bilibili.com/video/av170001'));
  assert.ok(isBilibiliVideoUrl('http://www.bilibili.com/video/BV1xx411c7mD?p=2'));
});

test('B 站视频链接判定：b23.tv 短链通过（服务端跟随重定向解析）', () => {
  assert.ok(isBilibiliVideoUrl('https://b23.tv/abCd123'));
  assert.ok(isBilibiliVideoUrl('http://b23.tv/BV1xx411c7mD'));
});

test('B 站视频链接判定：假域名/非视频页拒绝', () => {
  assert.ok(!isBilibiliVideoUrl('https://bilibili.com.evil.com/video/BV1xx411c7mD'));
  assert.ok(!isBilibiliVideoUrl('https://www.bilibili.com/'));
  assert.ok(!isBilibiliVideoUrl('https://space.bilibili.com/123456'));
  assert.ok(!isBilibiliVideoUrl('https://youtube.com/watch?v=x'));
});
