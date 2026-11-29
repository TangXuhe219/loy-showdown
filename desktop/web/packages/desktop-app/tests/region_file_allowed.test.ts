/**
 * 单测：区域表放行判据（`regionFileAllowed`）。
 *
 * 运行：`node --test tests/region_file_allowed.test.ts`
 *
 * 背景（2026-11-15 局16 实机）：用户以 **640×480 客户区**（4:3 小窗，游戏真实分辨率）游玩，
 * 标定清单里只有 1280×960 / 2048×1536 两份 4:3 表 ⇒ 旧实现（只认文件名自洽或 2% 近档）
 * 直接抛 `CalibrationGeometryMismatchError`，视觉链整局 dead。
 *
 * 区域表是**比例**定义（`*_ratio` + `relative_to_screen`），同一宽高比下与像素尺寸无关，
 * 因此允许迁移；但**只允许 aspect 差 ≤0.5% 的那一份**，不同宽高比一律不放行
 * （09-16 那批「读出邻域文本」的帧正是未被 aspect 闸挡住才误判的）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regionFileAllowed, matchCalibGeometry } from '../src/lib/regionCalibration.ts';

test('文件名自洽：分辨率与档位完全一致 ⇒ 放行', () => {
  assert.equal(regionFileAllowed(1920, 1080, 'regions_pc_1_78(1920x1080).json'), true);
});

test('640×480（4:3 真实小窗）⇒ 迁移 1280×960 的比例放行', () => {
  const m = matchCalibGeometry(640, 480);
  assert.equal(m.trusted, false, '640×480 本身不在清单里（2% 近档不成立）');
  assert.ok(m.aspectEntry, '应找到同宽高比档');
  assert.equal(m.aspectEntry?.file, 'regions_pc_1_33(1280x960).json');
  assert.equal(regionFileAllowed(640, 480, 'regions_pc_1_33(1280x960).json', m), true);
});

test('640×480 不得套用 16:9 档位（aspect 不同）', () => {
  assert.equal(regionFileAllowed(640, 480, 'regions_pc_1_78(1920x1080).json'), false);
});

test('426×320（同样 4:3 的更小窗）⇒ 仍迁移 4:3 表', () => {
  const m = matchCalibGeometry(426, 320);
  assert.equal(regionFileAllowed(426, 320, 'regions_pc_1_33(1280x960).json', m), true);
  assert.equal(regionFileAllowed(426, 320, 'regions_pc_1_78(1920x1080).json', m), false);
});

test('异构几何（09-16 误判帧）不得放行迁移', () => {
  // 1566×2079（竖屏异常）/ 1284×1027（近 5:4）都不命中任何 aspect 档。
  for (const [w, h] of [[1566, 2079], [1284, 1027]] as const) {
    const m = matchCalibGeometry(w, h);
    assert.equal(m.trusted, false);
    assert.equal(regionFileAllowed(w, h, 'regions_pc_1_33(1280x960).json', m), false, `${w}x${h} 不应迁移`);
    assert.equal(regionFileAllowed(w, h, 'regions_pc_1_78(1920x1080).json', m), false);
  }
});

test('2% 近档（取整/DPI 边界）仍然放行', () => {
  // 1920×1200 清单内有；这里用 1917×1077（16:9，偏差 <0.2%）验证 trusted 分支。
  const m = matchCalibGeometry(1917, 1077);
  assert.equal(m.trusted, true);
  assert.equal(regionFileAllowed(1917, 1077, 'regions_pc_1_78(1920x1080).json', m), true);
});
