import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OVERLAY_FONT_SCALE_DEFAULT,
  OVERLAY_FONT_SCALE_MAX,
  OVERLAY_FONT_SCALE_MIN,
  clampOverlayFontScale,
  effectiveOverlayFontK,
  previewMainFontPx,
  resolutionFontFactor,
} from '../src/overlay/overlayFontScale.ts';

test('clampOverlayFontScale：合法范围内四舍五入，越界与脏值收敛', () => {
  assert.equal(clampOverlayFontScale(100), 100);
  assert.equal(clampOverlayFontScale(125), 125);
  assert.equal(clampOverlayFontScale(50), OVERLAY_FONT_SCALE_MIN);
  assert.equal(clampOverlayFontScale(240), OVERLAY_FONT_SCALE_MAX);
  assert.equal(clampOverlayFontScale(Number.NaN), OVERLAY_FONT_SCALE_DEFAULT);
});

test('resolutionFontFactor：1080p=1.00 / 2K@100%=1.20 / 2K@125%温和不爆大 / 小屏保底0.92', () => {
  assert.equal(resolutionFontFactor(1080), 1.0);
  assert.ok(Math.abs(resolutionFontFactor(1440) - 1.2) < 0.001);
  assert.ok(resolutionFontFactor(1152) > 1.02 && resolutionFontFactor(1152) < 1.06);
  assert.equal(resolutionFontFactor(2160), 1.25);
  assert.equal(resolutionFontFactor(720), 0.92);
});

test('previewMainFontPx：1080p 默认 15px、2K 默认 18px、用户拉到 120% 同步放大', () => {
  assert.equal(previewMainFontPx(1080, 100), 15);
  assert.equal(previewMainFontPx(1440, 100), 18);
  assert.equal(previewMainFontPx(1440, 120), 22);
  assert.equal(effectiveOverlayFontK(1440, 100), 1.2);
});
