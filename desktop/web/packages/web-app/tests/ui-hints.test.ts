/**
 * 「不再提示」勾选语义测试（2026-11-21 · RM-UI-011）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/ui-hints.test.ts
 *
 * 用户 2026-11-21 定稿语义：
 * - 勾选框默认不勾；**只有勾选后确认**才落永久标记（账号级 + 本地镜像）；
 * - **未勾选确认** = 本次会话内不再弹，但**不写任何持久化标记**（下次启动仍会弹）。
 *
 * 本测试锁三件事：会话抑制不落盘、勾选才落盘并推送、远端 true 覆盖镜像。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createUiHints } from '../src/core/uiHintsState.ts';

const LOCAL_KEYS = { iv_tip_dismissed: 'k_iv', mode_guide_dismissed: 'k_mode' };

/** 建一套内存依赖（可多次复用模拟「刷新页面」= 新实例 + 保留存储）。 */
function harness(storage = new Map<string, string>()) {
  const pushed: Record<string, boolean>[] = [];
  const hints = createUiHints(
    {
      readLocal: (k) => storage.get(k) ?? null,
      writeLocal: (k, v) => void storage.set(k, v),
      pushRemote: async (patch) => {
        pushed.push(patch);
      },
    },
    LOCAL_KEYS,
  );
  return { hints, storage, pushed };
}

test('默认不勾：全新用户两条提示都未抑制', () => {
  const { hints } = harness();
  assert.equal(hints.isDismissed('iv_tip_dismissed'), false);
  assert.equal(hints.isDismissed('mode_guide_dismissed'), false);
});

test('未勾选确认：本会话抑制，但不写存储也不推送', async () => {
  const { hints, storage, pushed } = harness();
  hints.ackForSession('iv_tip_dismissed');
  assert.equal(hints.isDismissed('iv_tip_dismissed'), true, '本次会话内不再弹');
  assert.equal(storage.size, 0, '未勾选不得写任何持久化标记');
  await Promise.resolve();
  assert.equal(pushed.length, 0, '未勾选不得推送账号级标记');
  // 会话抑制只活在本实例：新实例（= 刷新页面）仍会弹
  const next = createUiHints(
    { readLocal: (k) => storage.get(k) ?? null, writeLocal: () => {}, pushRemote: async () => {} },
    LOCAL_KEYS,
  );
  assert.equal(next.isDismissed('iv_tip_dismissed'), false, '下次启动仍会弹');
});

test('勾选确认：写本地镜像 + 推送账号级，且跨实例（重装后拉取）生效', async () => {
  const { hints, storage, pushed } = harness();
  hints.dismissForever('mode_guide_dismissed');
  assert.equal(hints.isDismissed('mode_guide_dismissed'), true);
  assert.equal(storage.get('k_mode'), '1', '落本地镜像');
  await Promise.resolve();
  assert.deepEqual(pushed, [{ mode_guide_dismissed: true }], '推送账号级合并补丁');
  // 新实例从镜像读 = 不再弹
  const next = createUiHints(
    { readLocal: (k) => storage.get(k) ?? null, writeLocal: () => {}, pushRemote: async () => {} },
    LOCAL_KEYS,
  );
  assert.equal(next.isDismissed('mode_guide_dismissed'), true);
});

test('远端 true 覆盖镜像；false/缺键不写（不反向清除本地）', () => {
  const { hints, storage } = harness();
  hints.applyRemote({ iv_tip_dismissed: true, mode_guide_dismissed: false });
  assert.equal(storage.get('k_iv'), '1');
  assert.equal(storage.has('k_mode'), false);
  assert.equal(hints.isDismissed('iv_tip_dismissed'), true);
});

test('两个提示互不影响：已落的引导标记不抑制 IV 弹窗', () => {
  const { hints } = harness();
  hints.dismissForever('mode_guide_dismissed');
  assert.equal(hints.isDismissed('mode_guide_dismissed'), true);
  assert.equal(hints.isDismissed('iv_tip_dismissed'), false);
});
