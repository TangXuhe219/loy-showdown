/**
 * 文章详情路由判定单测（ADR-191 修订）
 *
 * 壳层靠它决定「文章页不弹开发进度公告 / 标题交给页面自管」，
 * 因此必须把编辑页与多段路径排除干净（否则新建文章也会被当成详情页）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isArticleDetailPath } from '../src/utils/articleRoute';

test('isArticleDetailPath：详情页命中，编辑/列表/楼中楼不命中', () => {
  assert.equal(isArticleDetailPath('/articles/99cce20d-eba1-4c51-b40c-cd3502430cfd'), true);
  assert.equal(isArticleDetailPath('/articles/abc/'), true);
  assert.equal(isArticleDetailPath('/articles/editor'), false);
  assert.equal(isArticleDetailPath('/articles'), false);
  assert.equal(isArticleDetailPath('/articles/abc/edit'), false);
  assert.equal(isArticleDetailPath('/articles/abc/comments/c1'), false);
  assert.equal(isArticleDetailPath('/'), false);
});
