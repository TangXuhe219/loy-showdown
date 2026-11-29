/**
 * ADR-264 D1 单测：真相比对纯核心（分歧夹具）。
 *
 * 运行：`cd desktop/web/packages/desktop-app && node --test tests/*.test.ts`
 * （Node 22.15+ 原生类型擦除；本模块零依赖 ⇒ 不需要 web-app 的解析钩子）
 *
 * 覆盖 ADR §四 P0 验收①：构造已知分歧夹具 ⇒ 计数/样例/覆盖率汇总正确。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDiffTracker,
  normalizeForCompare,
} from '../src/lib/truthCompareCore.ts';

test('名字归一只去形态括注/空白，不做同族容错', () => {
  assert.equal(normalizeForCompare('迪莫（战斗形态）'), '迪莫');
  assert.equal(normalizeForCompare(' 迪莫 '), '迪莫');
  assert.equal(normalizeForCompare('迪莫(火)'), '迪莫');
  // 不同名不归一（分歧要看得见）
  assert.notEqual(normalizeForCompare('迪莫'), normalizeForCompare('烈火战神'));
  assert.equal(normalizeForCompare(null), '');
});

test('相同值 ⇒ 计入分母但不计分歧、不落日志', () => {
  const t = createDiffTracker();
  const r = t.note('turn', 'turn', '12', '12');
  assert.deepEqual(r, { counted: true, mismatch: false, logLine: null });
  assert.equal(t.snapshot().stats.turn.compared, 1);
  assert.equal(t.snapshot().stats.turn.mismatch, 0);
});

test('形态括注差异不算分歧（展示口径归一）', () => {
  const t = createDiffTracker();
  const r = t.note('active', 'active.my', '迪莫（战斗形态）', '迪莫');
  assert.equal(r.counted, true);
  assert.equal(r.mismatch, false);
});

test('已知分歧夹具 ⇒ 计分歧 + 样例 + 日志行', () => {
  const t = createDiffTracker();
  const r = t.note('active', 'active.enemy', '水灵', '翼龙');
  assert.equal(r.counted, true);
  assert.equal(r.mismatch, true);
  assert.ok(r.logLine && r.logLine.includes('legacy=「水灵」'));
  assert.ok(r.logLine && r.logLine.includes('truth=「翼龙」'));
  const snap = t.snapshot();
  assert.equal(snap.stats.active.mismatch, 1);
  assert.equal(snap.samples.length, 1);
  assert.equal(snap.samples[0].field, 'active.enemy');
});

test('任一侧为空 ⇒ 不可比（不计分母、不算分歧）——「没证据」≠「一致」', () => {
  const t = createDiffTracker();
  assert.equal(t.note('active', 'active.my', '', '迪莫').counted, false);
  assert.equal(t.note('active', 'active.my', '迪莫', '').counted, false);
  const snap = t.snapshot();
  assert.equal(snap.stats.active.compared, 0);
  assert.equal(snap.stats.active.mismatch, 0);
});

test('同一对重复出现只计一次（高频构建去重）', () => {
  const t = createDiffTracker();
  t.note('turn', 'turn', '12', '13');
  const again = t.note('turn', 'turn', '12', '13');
  assert.equal(again.counted, false);
  assert.equal(t.snapshot().stats.turn.compared, 1);
  // 值变化 ⇒ 新的一次
  assert.equal(t.note('turn', 'turn', '13', '13').counted, true);
  assert.equal(t.snapshot().stats.turn.compared, 2);
});

test('日志有上限、计数不受限（证据无界）', () => {
  const t = createDiffTracker({ maxLogs: 2 });
  for (let i = 0; i < 5; i += 1) {
    t.note('skillFace', `skillFace.my`, `宠:${i}`, `宠:${i + 100}`);
  }
  const snap = t.snapshot();
  assert.equal(snap.logs, 2);
  assert.equal(snap.stats.skillFace.mismatch, 5);
  assert.ok(t.summary().includes('已达上限'));
});

test('汇总行必带可比覆盖率：零可比时明示「不构成退役证据」', () => {
  const t = createDiffTracker();
  // 只有不可比样本
  t.note('active', 'active.my', '', '迪莫');
  const s = t.summary();
  assert.ok(s.includes('无可比样本'));
  assert.ok(s.includes('本轮不构成退役证据'));
  assert.ok(s.includes('回合 0/0'));
});

test('汇总行给三面分子/分母 + 分歧样例', () => {
  const t = createDiffTracker();
  t.note('turn', 'turn', '12', '12');
  t.note('active', 'active.my', '迪莫', '翼龙');
  t.note('skillFace', 'skillFace.my', '迪莫:1/2', '迪莫:1/2');
  const s = t.summary();
  assert.ok(s.includes('回合 0/1'));
  assert.ok(s.includes('出战 1/1'));
  assert.ok(s.includes('技能面 0/1'));
  assert.ok(s.includes('active.my「迪莫」vs「翼龙」'));
});

test('换局（epoch 变化）清空，同值幂等', () => {
  const t = createDiffTracker();
  t.setEpoch(7);
  t.note('turn', 'turn', '5', '6');
  assert.equal(t.snapshot().stats.turn.mismatch, 1);
  t.setEpoch(7); // 同值不清
  assert.equal(t.snapshot().stats.turn.mismatch, 1);
  t.setEpoch(8); // 换局
  const snap = t.snapshot();
  assert.equal(snap.stats.turn.mismatch, 0);
  assert.equal(snap.stats.turn.compared, 0);
  assert.equal(snap.epoch, 8);
  assert.equal(snap.samples.length, 0);
  assert.equal(snap.logs, 0);
});

test('技能面乱序 id 视为一致（排序后比较）——由适配层排序，核心只比字符串', () => {
  const t = createDiffTracker();
  // 适配层已排序：这里验证「排序后字符串相同 ⇒ 无分歧」这一契约
  const r = t.note('skillFace', 'skillFace.my', '迪莫:1/2/3', '迪莫:1/2/3');
  assert.equal(r.mismatch, false);
});

test('新增对拍面 roster / board 被独立计数（2026-11-13 局6 批5）', () => {
  const t = createDiffTracker();
  // 名单面：显示顺序与真值不同 ⇒ 记一条分歧
  const r1 = t.note('roster', 'roster.enemy', '卡瓦重/雪影娃娃', '卡瓦重/尖嘴狐仙');
  assert.equal(r1.mismatch, true);
  // 号位面：协议 equippedIds（有序）vs 面板号位行
  const r2 = t.note('board', 'board.my.0', '齿轮切开/轴承支撑', '轴承支撑/齿轮切开');
  assert.equal(r2.mismatch, true);
  const snap = t.snapshot();
  assert.equal(snap.stats.roster.mismatch, 1);
  assert.equal(snap.stats.roster.compared, 1);
  assert.equal(snap.stats.board.mismatch, 1);
  assert.equal(snap.stats.board.compared, 1);
  // 不得串到既有面
  assert.equal(snap.stats.skillFace.compared, 0);
});
