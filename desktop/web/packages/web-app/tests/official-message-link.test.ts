/**
 * 官方消息结构化跳转契约测试（ADR-523）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/official-message-link.test.ts
 *
 * 锁两件事：① feedback 关联生成「我的提交 Tab + 反馈 id」深链；
 * ② 缺失/未知 link_type 返回 null（只消费服务端结构化字段，不猜测消息正文 —— L1-019）。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { officialMessageLinkRoute } from '../src/components/message/sourceNavigation.ts';

test('feedback 关联 → 我的提交 Tab 并携带反馈 id', () => {
  assert.equal(officialMessageLinkRoute('feedback', '42'), '/feedback?tab=mine&feedback=42');
});

test('缺失或未知 link_type 返回 null（不猜测正文）', () => {
  assert.equal(officialMessageLinkRoute(null, '42'), null);
  assert.equal(officialMessageLinkRoute('feedback', null), null);
  assert.equal(officialMessageLinkRoute('unknown', '42'), null);
});

test('link_id 做 URL 编码', () => {
  assert.equal(officialMessageLinkRoute('feedback', 'a b'), '/feedback?tab=mine&feedback=a%20b');
});
