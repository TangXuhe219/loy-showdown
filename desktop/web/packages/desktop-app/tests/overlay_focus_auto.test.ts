/**
 * 推断页「视角自动跟随」设置（`web-app/src/core/overlayFocusAuto.ts`）——2026-11-26 用户口径：
 * 「回合推进了视角会自动切，可以在设置开启或关闭视角自动，默认是开启的」。
 *
 * 锁死三件事：①缺省（未设置 / 存储不可用）= 开；②写 '0' = 关、'1' = 开；③只认 '0'（其它脏值按开）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFocusAutoFollow, writeFocusAutoFollow } from '../../web-app/src/core/overlayFocusAuto.ts';

function withStorage(impl: { getItem?: (k: string) => string | null; setItem?: (k: string, v: string) => void } | null) {
  const g = globalThis as { localStorage?: unknown };
  const prev = g.localStorage;
  g.localStorage = impl;
  return () => {
    g.localStorage = prev;
  };
}

test('缺省 = 开（未设置 / 存储不可用都不当作关闭）', () => {
  const restore = withStorage({ getItem: () => null, setItem: () => {} });
  try {
    assert.equal(readFocusAutoFollow(), true);
  } finally {
    restore();
  }
  const restoreNull = withStorage(null);
  try {
    assert.equal(readFocusAutoFollow(), true, 'localStorage 不可用 ⇒ 默认开');
  } finally {
    restoreNull();
  }
});

test("写 '0' = 关、'1' = 开；脏值按开（不猜其它含义）", () => {
  const store = new Map<string, string>();
  const restore = withStorage({
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => void store.set(k, v),
  });
  try {
    writeFocusAutoFollow(false);
    assert.equal(store.get('assistant_overlay_focus_auto'), '0');
    assert.equal(readFocusAutoFollow(), false);
    writeFocusAutoFollow(true);
    assert.equal(store.get('assistant_overlay_focus_auto'), '1');
    assert.equal(readFocusAutoFollow(), true);
    store.set('assistant_overlay_focus_auto', 'garbage');
    assert.equal(readFocusAutoFollow(), true, '脏值按默认开');
  } finally {
    restore();
  }
});
