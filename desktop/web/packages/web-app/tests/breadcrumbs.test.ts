/**
 * 面包屑层级解析单测（2026-10-28 · 用户反馈「所有页面缺少面包屑」）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/breadcrumbs.test.ts
 *
 * 覆盖：
 * - 4 个 Tab 根页不产生面包屑（段数 < 2）；
 * - 列表页 = 模块 › 当前页；详情页 = 模块 › 列表 › 当前页；
 * - 详情页没有专属标题时，末段复用列表标题且不可点（不出现两个同名段）；
 * - 三级路径（阵容评论 / 文章评论）逐级可回溯；
 * - 沉浸式页面（聊天/对战/选秀征召）显式隐藏。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isBreadcrumbHidden, resolveBreadcrumbs } from '../src/utils/breadcrumbs.ts';

test('4 个 Tab 根页不显示面包屑（段数 < 2）', () => {
  for (const path of ['/', '/tools', '/party', '/profile']) {
    assert.ok(resolveBreadcrumbs(path).length < 2, `${path} 不应出现面包屑`);
  }
});

test('列表页 = 模块 › 列表标题', () => {
  assert.deepEqual(resolveBreadcrumbs('/pets'), [
    { labelKey: 'nav_tools', path: '/tools' },
    { labelKey: 'pet_list_title' },
  ]);
});

test('详情页 = 模块 › 列表（可点）› 当前页', () => {
  assert.deepEqual(resolveBreadcrumbs('/articles/abc'), [
    { labelKey: 'nav_showdown', path: '/' },
    { labelKey: 'article_title', path: '/articles' },
    { labelKey: 'article_detail_title' },
  ]);
});

test('详情页无专属标题时保留父级链接并补「详情」段（父级必须可点）', () => {
  assert.deepEqual(resolveBreadcrumbs('/pets/123'), [
    { labelKey: 'nav_tools', path: '/tools' },
    { labelKey: 'pet_list_title', path: '/pets' },
    { labelKey: 'breadcrumb_detail' },
  ]);
});

test('回归：除末段外每一段都必须可点（2026-10-28 用户反馈「面包屑需要可以点击」）', () => {
  const routes = [
    '/pets',
    '/pets/123',
    '/skills/9',
    '/terms/t1',
    '/data/pets/喵喵',
    '/battles/b1',
    '/teams/t1',
    '/builds/b1',
    '/lineups/l1',
    '/lineups/l1/comments/c1',
    '/articles/a1',
    '/articles/a1/edit',
    '/messages/official',
    '/ai-assistant/models',
    '/settings',
  ];
  for (const route of routes) {
    const crumbs = resolveBreadcrumbs(route);
    crumbs.slice(0, -1).forEach((crumb) => {
      assert.ok(crumb.path, `${route} 的祖先段「${crumb.labelKey}」缺少可点路径`);
    });
    // 末段是当前页，不带 path（不渲染成链接）。
    assert.equal(crumbs[crumbs.length - 1].path, undefined, `${route} 末段应为当前页`);
  }
});

test('三级路径逐级可回溯（阵容评论）', () => {
  assert.deepEqual(resolveBreadcrumbs('/lineups/l1/comments/c1'), [
    { labelKey: 'nav_party', path: '/party' },
    { labelKey: 'lineup_plaza_title', path: '/lineups' },
    { labelKey: 'lineup_detail_title', path: '/lineups/l1' },
    { labelKey: 'comment_thread_title' },
  ]);
});

test('三级路径逐级可回溯（文章评论）', () => {
  assert.deepEqual(resolveBreadcrumbs('/articles/a1/comments/c1'), [
    { labelKey: 'nav_showdown', path: '/' },
    { labelKey: 'article_title', path: '/articles' },
    { labelKey: 'article_detail_title', path: '/articles/a1' },
    { labelKey: 'comment_thread_title' },
  ]);
});

test('队伍编辑 / 关注列表的父级指向正确页面（可点回列表 / 对方主页）', () => {
  assert.deepEqual(
    resolveBreadcrumbs('/teams/t1').map((c) => [c.labelKey, c.path]),
    [
      ['nav_party', '/party'],
      ['config_title', '/teams'],
      ['team_edit_title', undefined],
    ],
  );
  assert.deepEqual(
    resolveBreadcrumbs('/follow/u1').map((c) => [c.labelKey, c.path]),
    [
      ['nav_profile', '/profile'],
      ['user_profile_title_others', '/u/u1'],
      ['follow_list_title', undefined],
    ],
  );
});

test('消息域子页挂在消息中心下', () => {
  const crumbs = resolveBreadcrumbs('/messages/official');
  assert.equal(crumbs[0].labelKey, 'nav_profile');
  assert.deepEqual(crumbs[1], { labelKey: 'msg_center_title', path: '/messages' });
  assert.equal(crumbs[2].labelKey, 'official_msg_title');
});

test('沉浸式页面隐藏面包屑', () => {
  for (const path of ['/messages/chat/c1', '/online-battle', '/ai-battle/battle', '/draft-live']) {
    assert.equal(isBreadcrumbHidden(path), true, `${path} 应隐藏面包屑`);
  }
  assert.equal(isBreadcrumbHidden('/pets'), false);
  assert.equal(isBreadcrumbHidden('/messages/chat-settings/c1'), false);
});
