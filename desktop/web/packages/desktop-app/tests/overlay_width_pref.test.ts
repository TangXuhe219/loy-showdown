/**
 * 浮窗宽度偏好解析守卫（ADR-399 · 2026-11-24）。
 *
 * 背景：v1 偏好用 `Math.max(saved, 760)` 把所有用户抬到 ≥760 并落盘（「下限」语义）。
 * 技能区改单列后目标宽 440，但单改常量对已存 760 的用户无效 ⇒ 需要 v2 一次性迁移。
 * 本测试锁住三件事：①迁移命中「恰等于旧迁移值」；②**绝不改用户自己拖的宽度**；
 * ③迁移幂等（迁移后用户再拖，重启保持）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OVERLAY_WIDTH_DEFAULT,
  OVERLAY_WIDTH_LEGACY_FLOOR,
  OVERLAY_WIDTH_MIGRATED_KEY,
  OVERLAY_WIDTH_MIN,
  OVERLAY_WIDTH_PREF_KEY,
  resolveOverlayWidth,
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

test('无偏好（全新用户）⇒ 默认 440，并写偏好 + 迁移标记', () => {
  const s = storeOf();
  const r = resolveOverlayWidth(s);
  assert.equal(r.effective, OVERLAY_WIDTH_DEFAULT);
  assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), '440');
  assert.equal(s.data.get(OVERLAY_WIDTH_MIGRATED_KEY), '1');
  assert.equal(r.migrated, true);
});

test('当年被程序抬到 760（最常见）⇒ 迁移降回 440', () => {
  const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: String(OVERLAY_WIDTH_LEGACY_FLOOR) });
  const r = resolveOverlayWidth(s);
  assert.equal(r.effective, 440);
  assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), '440', '偏好键被改写为 440');
  assert.equal(r.wrotePreference, true);
});

// ★ 核心：迁移只认「恰等于 760」。用户自己拖的任何宽度都必须原样保留。
for (const w of [350, 400, 500, 600, 700, 720, 800, 900, 1000]) {
  test(`用户自己拖到 ${w} ⇒ 尊重，不动`, () => {
    const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: String(w) });
    const r = resolveOverlayWidth(s);
    assert.equal(r.effective, w);
    assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), String(w), '偏好键不得被改写');
    assert.equal(r.wrotePreference, false);
  });
}

test('迁移幂等：迁移后用户拖到 820，重启保持 820 且不再迁移', () => {
  const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: '760' });
  assert.equal(resolveOverlayWidth(s).effective, 440);
  // 用户之后手动拖宽
  s.data.set(OVERLAY_WIDTH_PREF_KEY, '820');
  const again = resolveOverlayWidth(s);
  assert.equal(again.effective, 820);
  assert.equal(again.migrated, false, '迁移标记已存在 ⇒ 不再执行迁移');
  assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), '820');
});

test('已迁移用户即使偏好恰为 760 也不再被改（标记优先于值）', () => {
  // 场景：用户在 v2 之后自己把窗口拖回了 760 —— 这是用户选择，必须保留。
  const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: '760', [OVERLAY_WIDTH_MIGRATED_KEY]: '1' });
  const r = resolveOverlayWidth(s);
  assert.equal(r.effective, 760);
  assert.equal(r.migrated, false);
  assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), '760');
});

test('脏值：低于下限 / 非数字 / 空 ⇒ 回默认 440', () => {
  for (const bad of ['100', '279', 'abc', '', '-5']) {
    const s = storeOf({ [OVERLAY_WIDTH_PREF_KEY]: bad });
    const r = resolveOverlayWidth(s);
    assert.equal(r.effective, 440, `脏值 "${bad}" 应回默认`);
    assert.equal(s.data.get(OVERLAY_WIDTH_PREF_KEY), '440', `脏值 "${bad}" 应被改写`);
  }
});

test('常量契约：默认宽与 Rust OVERLAY_WIDTH 同值；下限 = 建窗 min_inner_size', () => {
  assert.equal(OVERLAY_WIDTH_DEFAULT, 440);
  assert.equal(OVERLAY_WIDTH_MIN, 280);
  assert.equal(OVERLAY_WIDTH_LEGACY_FLOOR, 760);
});
