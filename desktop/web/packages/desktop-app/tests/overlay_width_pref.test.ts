/**
 * 浮窗宽/高偏好解析守卫（ADR-436 D2 · 2026-12-01）。
 *
 * 锁住四件事：① 全新用户默认 760×500（横宽双列）；② v3 一次性迁移仅命中旧默认 440；
 * ③ 尊重用户自己拖过的非 440 宽度；④ 迁移幂等，且高度偏好可正确读写与兜底。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OVERLAY_HEIGHT_DEFAULT,
  OVERLAY_HEIGHT_MIN,
  OVERLAY_HEIGHT_PREF_KEY,
  OVERLAY_WIDTH_DEFAULT,
  OVERLAY_WIDTH_LEGACY_DEFAULT,
  OVERLAY_WIDTH_MAX,
  OVERLAY_WIDTH_MIGRATED_KEY,
  OVERLAY_WIDTH_MIN,
  OVERLAY_WIDTH_PREF_KEY,
  resolveOverlayHeight,
  resolveOverlayWidth,
  saveOverlayHeight,
  type WidthPrefStore,
} from '../src/overlay/overlayWidthPref.ts';

function storeOf(init: Record<string, string> = {}): WidthPrefStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(init));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
  };
}

test('无偏好（全新用户）⇒ 默认 760，并写偏好 + v3 迁移标记', () => {
  const s = storeOf();
  const r = resolveOverlayWidth(s);
  assert.equal(r.effective, OVERLAY_WIDTH_DEFAULT);
  assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), '760');
  assert.equal(s.data.get(OVERLAY_WIDTH_MIGRATED_KEY), '1');
  assert.equal(r.migrated, true);
});

test('旧版默认 440 ⇒ v3 迁移升级为横宽默认 760', () => {
  const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: String(OVERLAY_WIDTH_LEGACY_DEFAULT) });
  const r = resolveOverlayWidth(s);
  assert.equal(r.effective, 760);
  assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), '760');
  assert.equal(r.wrotePreference, true);
});

for (const w of [360, 400, 500, 600, 700, 820, 960, 1180]) {
  test(`用户自己拖到 ${w} ⇒ 尊重，不动`, () => {
    const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: String(w) });
    const r = resolveOverlayWidth(s);
    assert.equal(r.effective, w);
    assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), String(w));
    assert.equal(r.wrotePreference, false);
  });
}

test('迁移幂等：迁移后用户拖回 440（偏好窄竖态）⇒ 重启保留 440 不再覆盖', () => {
  const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: '440' });
  assert.equal(resolveOverlayWidth(s).effective, 760);
  s.data.set(OVERLAY_WIDTH_PREF_KEY, '440');
  const again = resolveOverlayWidth(s);
  assert.equal(again.effective, 440);
  assert.equal(again.migrated, false);
});

test('脏值与超限值：低于下限回默认 760，超过上限钳到 1200', () => {
  for (const bad of ['100', '339', 'abc', '', '-5']) {
    const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: bad });
    const r = resolveOverlayWidth(s);
    assert.equal(r.effective, 760);
  }
  const big = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: '1800', [OVERLAY_WIDTH_MIGRATED_KEY]: '1' });
  assert.equal(resolveOverlayWidth(big).effective, OVERLAY_WIDTH_MAX);
});

test('高度偏好读写：缺省/脏值回 500，保存后精准读回', () => {
  const s = storeOf();
  assert.deepEqual(resolveOverlayHeight(s), { effective: OVERLAY_HEIGHT_DEFAULT, hasSaved: false });
  saveOverlayHeight(s, 100);
  assert.equal(s.data.get(OVERLAY_HEIGHT_PREF_KEY), undefined);
  saveOverlayHeight(s, 612.4);
  assert.deepEqual(resolveOverlayHeight(s), { effective: 612, hasSaved: true });
});

test('常量契约：默认宽/高与 Rust assistant_overlay.rs 同值', () => {
  assert.equal(OVERLAY_WIDTH_DEFAULT, 760);
  assert.equal(OVERLAY_HEIGHT_DEFAULT, 500);
  assert.equal(OVERLAY_WIDTH_MIN, 340);
  assert.equal(OVERLAY_HEIGHT_MIN, 280);
  assert.equal(OVERLAY_WIDTH_MAX, 1200);
});
