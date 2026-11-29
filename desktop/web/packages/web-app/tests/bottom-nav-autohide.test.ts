/**
 * 底栏滚动显隐判定核心单测（ADR-051 验收）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/bottom-nav-autohide.test.ts
 *
 * 覆盖（对齐 bottomNavAutoHideCore 全部导出与 ADR-051 AD-6 各条规则）：
 * - **方向口径**：内容前进 → 隐藏；内容回看 → 显示；纯回看永不隐藏（方向做反的回归哨兵）。
 * - **方向迟滞**：换向未逾阈值不切换；往返抖动不隐藏。
 * - **首次隐藏门槛**：净前进未过门槛不隐藏。
 * - **到顶必显**：净前进量归零即显示。
 * - **不足一屏不隐藏**。
 * - **容器高度变化**不参与方向判定（底栏自身收敛 / 软键盘引发的 scrollTop 夹取防自激）。
 * - **换滚动容器**复位累计量；`reset()` 复位为显示态。
 * - **回调只在结果变化时触发**（防每帧写 store）。
 *
 * ⚠️ 方向做反属静默缺陷（不报错、行为与设计相反，且肉眼看像「跟随手指」），故方向语义在此
 * 钉成可回归断言。注意判定核心接收的 `scrollTop` 增量**正值即前进**（与 Android 侧的
 * 状态机同口径；Compose 原生符号相反，换算在 BottomBarScrollConnection 内完成）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createBottomNavHideTracker,
  FIRST_HIDE_PX,
  HYSTERESIS_PX,
} from '../src/core/bottomNavAutoHideCore.ts';

/** 便捷构造：以 px 为单位喂入绝对 scrollTop 序列，返回最终 hidden 与回调轨迹 */
function run(sequence: number[], opts: { clientHeight?: number; scrollable?: boolean } = {}) {
  const events: boolean[] = [];
  const tracker = createBottomNavHideTracker((hidden) => events.push(hidden));
  const clientHeight = opts.clientHeight ?? 800;
  const scrollable = opts.scrollable ?? true;
  const key = {}; // 同一容器引用

  // 首帧建立基线（scrollTop = 0）
  tracker.push(key, 0, clientHeight, scrollable);
  for (const y of sequence) tracker.push(key, y, clientHeight, scrollable);

  return { hidden: tracker.hidden, events };
}

test('内容前进逾门槛则隐藏（方向口径：scrollTop 增加 → 隐藏）', () => {
  // 净前进 20+20+20+20 = 80 > FIRST_HIDE(56)，同向累计 80 ≥ HYSTERESIS(24)
  const { hidden } = run([20, 40, 60, 80]);
  assert.equal(hidden, true);
});

test('内容回看逾阈值则显示', () => {
  const events: boolean[] = [];
  const tracker = createBottomNavHideTracker((h) => events.push(h));
  const key = {};
  tracker.push(key, 0, 800, true);
  for (const y of [20, 40, 60, 80]) tracker.push(key, y, 800, true);
  assert.equal(tracker.hidden, true, '前置条件：已隐藏');

  // 回看：80 → 40 → 0（同向累计 -80 ≤ -24）
  tracker.push(key, 40, 800, true);
  tracker.push(key, 0, 800, true);
  assert.equal(tracker.hidden, false, '回看应恢复底栏');
});

test('纯回看永不隐藏（方向做反的回归哨兵）', () => {
  const events: boolean[] = [];
  const tracker = createBottomNavHideTracker((h) => events.push(h));
  const key = {};
  tracker.push(key, 400, 800, true);
  for (const y of [300, 200, 100, 0]) tracker.push(key, y, 800, true);
  assert.equal(tracker.hidden, false);
  assert.deepEqual(events, [], '纯回看不应产生任何隐藏回调');
});

test('换向未逾迟滞不切换', () => {
  // 前进 10（未达 24）→ 回看 10（换向即从 -10 重算）
  const { hidden } = run([10, 0]);
  assert.equal(hidden, false);
});

test('往复抖动不隐藏', () => {
  const seq: number[] = [];
  let y = 0;
  for (let i = 0; i < 12; i++) {
    y += 12;
    seq.push(y);
    y -= 12;
    seq.push(y);
  }
  const { hidden } = run(seq);
  assert.equal(hidden, false, '往复抖动不得触发隐藏');
});

test('轻推一下不隐藏（首隐门槛）', () => {
  // 同向累计 30 ≥ 24，但净前进 30 未过 56
  const { hidden } = run([30]);
  assert.equal(hidden, false);
  assert.ok(HYSTERESIS_PX < 30 && 30 < FIRST_HIDE_PX, '前提：30 介于两阈值之间');
});

test('回到顶部必显（净前进量归零）', () => {
  const events: boolean[] = [];
  const tracker = createBottomNavHideTracker((h) => events.push(h));
  const key = {};
  tracker.push(key, 0, 800, true);
  for (const y of [20, 40, 60, 80]) tracker.push(key, y, 800, true);
  assert.equal(tracker.hidden, true);

  tracker.push(key, 0, 800, true); // 一步回到顶部：净前进归零
  assert.equal(tracker.hidden, false, '净前进量归零（回到顶部）必须显示底栏');
});

test('不足一屏不隐藏', () => {
  const { hidden, events } = run([20, 40, 60, 80, 120], { scrollable: false });
  assert.equal(hidden, false);
  assert.deepEqual(events, []);
});

test('容器高度变化引发的 scrollTop 夹取不参与方向判定（防自激振荡）', () => {
  const events: boolean[] = [];
  const tracker = createBottomNavHideTracker((h) => events.push(h));
  const key = {};
  tracker.push(key, 0, 800, true);
  for (const y of [20, 40, 60, 80]) tracker.push(key, y, 800, true);
  assert.equal(tracker.hidden, true);

  // 底栏收敛使 <main> 变高 → clientHeight 800→884 → 浏览器把 scrollTop 从 80 夹到 44，
  // 若不识别容器高度变化，会伪造出「回看 -36」并把底栏重新弹出。
  tracker.push(key, 44, 884, true);
  assert.equal(tracker.hidden, true, '高度变化引发的夹取不得被当作回看');

  // 夹取之后的真实前进仍应正常判定
  tracker.push(key, 64, 884, true);
  assert.equal(tracker.hidden, true);
});

test('换滚动容器复位累计量', () => {
  const events: boolean[] = [];
  const tracker = createBottomNavHideTracker((h) => events.push(h));
  const keyA = {};
  tracker.push(keyA, 0, 800, true);
  for (const y of [20, 40, 60, 80]) tracker.push(keyA, y, 800, true);
  assert.equal(tracker.hidden, true);

  const keyB = {};
  tracker.push(keyB, 500, 800, true); // 新容器仅建立基线
  assert.equal(tracker.hidden, false, '换容器即视为新上下文 → 显示态');
  assert.deepEqual(events, [true, false]);
});

test('reset 复位为显示态', () => {
  const tracker = createBottomNavHideTracker(() => {});
  const key = {};
  tracker.push(key, 0, 800, true);
  for (const y of [20, 40, 60, 80]) tracker.push(key, y, 800, true);
  assert.equal(tracker.hidden, true);

  tracker.reset();
  assert.equal(tracker.hidden, false);
});

test('回调只在结果变化时触发（防每帧写 store）', () => {
  const events: boolean[] = [];
  const tracker = createBottomNavHideTracker((h) => events.push(h));
  const key = {};
  tracker.push(key, 0, 800, true);
  // 持续前进 20 步，隐藏后不应再重复回调
  for (let i = 1; i <= 20; i++) tracker.push(key, i * 20, 800, true);
  assert.deepEqual(events, [true]);
});
