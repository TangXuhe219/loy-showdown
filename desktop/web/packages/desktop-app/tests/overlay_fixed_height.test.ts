/**
 * ADR-404 E：浮窗高度只跟随推断页（`overlayFixedHeight.ts` 纯函数）。
 * 用户口径（2026-11-24）：「按推断页的高度来」「维持一个相对合适的固定的高度，不需要变化」。
 *
 * ★ ADR-423 D3（2026-11-28 实机问题 3）：补齐两个漏洞——
 * ① 推断页数据稀疏（本地模拟无预估）时量到的高度不再直接成为基准（有舒适下限）；
 * ② 推断页从未量过时，其他 tab 不再随内容收缩（旧行为 = 速度线 tab 整窗变矮）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COLLAPSED_TAB,
  DEFAULT_BASE_HEIGHT,
  INFERENCE_BASE_STORAGE_KEY,
  INFERENCE_TAB,
  MIN_CONTENT_HEIGHT,
  loadInferenceBase,
  nextOverlayHeight,
  saveInferenceBase,
} from '../src/overlay/overlayFixedHeight.ts';

test('推断页激活：窗口高 = max(量到, 舒适下限)，并记为基准', () => {
  assert.deepEqual(nextOverlayHeight(INFERENCE_TAB, 640, -1), { height: 640, inferenceBase: 640 });
  assert.deepEqual(nextOverlayHeight(INFERENCE_TAB, 700, 640), { height: 700, inferenceBase: 700 });
  // ★ ADR-423 D3：内容变矮也**不塌**（旧实现会把 560 当基准 ⇒ 稀疏局整窗压扁）。
  assert.deepEqual(nextOverlayHeight(INFERENCE_TAB, 560, 700), {
    height: DEFAULT_BASE_HEIGHT,
    inferenceBase: DEFAULT_BASE_HEIGHT,
  });
});

test('其他 tab 激活：沿用推断页基准——更矮不缩窗、更高也不撑窗（外层滚动）', () => {
  // 速度线内容 380 < 基准 640 ⇒ 窗口仍 640（用户看到的「切 tab 整窗变矮」即此）。
  assert.deepEqual(nextOverlayHeight(1, 380, 640), { height: 640, inferenceBase: 640 });
  // 军师内容 900 > 基准 640 ⇒ 窗口仍 640，超出部分外层滚动。
  assert.deepEqual(nextOverlayHeight(2, 900, 640), { height: 640, inferenceBase: 640 });
});

test('推断页尚未出现过：其他 tab 取舒适下限（旧行为随内容 = 收窄缺陷）', () => {
  assert.deepEqual(nextOverlayHeight(1, 380, -1), {
    height: DEFAULT_BASE_HEIGHT,
    inferenceBase: DEFAULT_BASE_HEIGHT,
  });
  assert.deepEqual(nextOverlayHeight(2, 0, -1), {
    height: DEFAULT_BASE_HEIGHT,
    inferenceBase: DEFAULT_BASE_HEIGHT,
  });
});

test('收起态：随内容收缩（不占整屏高），基准保留供再次展开使用', () => {
  assert.deepEqual(nextOverlayHeight(COLLAPSED_TAB, 44, 640), { height: 44, inferenceBase: 640 });
  assert.deepEqual(nextOverlayHeight(COLLAPSED_TAB, 44, -1), { height: 44, inferenceBase: -1 });
});

test('推断页量高过小（首帧 / 过渡态）不记基准', () => {
  assert.deepEqual(nextOverlayHeight(INFERENCE_TAB, MIN_CONTENT_HEIGHT, 640), {
    height: MIN_CONTENT_HEIGHT, inferenceBase: 640,
  });
  assert.deepEqual(nextOverlayHeight(INFERENCE_TAB, 0, -1), { height: 0, inferenceBase: -1 });
});

test('基准持久化：写读回一致；损坏/缺省 ⇒ -1（未量过）', () => {
  const mem = new Map<string, string>();
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
  };
  saveInferenceBase(712.6, store);
  assert.equal(mem.get(INFERENCE_BASE_STORAGE_KEY), '713', '写入取整');
  assert.equal(loadInferenceBase(store), 713);
  // 过小/损坏/缺省都不冒充基准。
  saveInferenceBase(0, store);
  assert.equal(loadInferenceBase(store), 713, '过小不覆盖');
  mem.set(INFERENCE_BASE_STORAGE_KEY, 'oops');
  assert.equal(loadInferenceBase(store), -1);
  assert.equal(loadInferenceBase(null), -1);
});
