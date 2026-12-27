/**
 * CORR-UI-006 / ADR-127 · 引擎判终局不得停军师 / 提前翻显示（2026-12-25 实机守卫）。
 *
 * 事故链（朋友反馈截图「我方胜利 + 推演中（0 次）+ 暂无建议」；本地 2026-12-25 21:18
 * 收尾窗与 2026-12-12 13:18:24 假终局各复现一次）：
 * - 引擎 `snap.finished=true` 时 `mirrorSnapshot` 立即 `decisionTracker.reset()` +
 *   `resetAdvisorSearchHost()` 停掉搜索 → 卡片掉回「推演中（0 次）/暂无建议」；
 *   若是**假终局**（协议还在打）则整局军师停算；
 * - DTO 直出 `finished: snap.finished` / `winner: snap.winner`（未按权威结算门控）→
 *   卡头提前显示「我方胜利」。
 *
 * 修复口径：引擎判终局只是辅助留痕；`finished/winner` 显示与决策点关闭/停搜索都只认
 * 权威结算（`authoritativeSettled`；结算边界由 `resetBattleMirrorForNewGame` 停算）。
 * 本文件走源文本守卫（mirror 依赖 Tauri 侧模块，不能直接 import）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

test('DTO finished/winner 按权威结算门控（不再直出引擎终局/胜者）', () => {
  assert.match(
    mirror,
    /\bfinished:\s*authoritativeSettled\s*&&\s*snap\.finished,/,
    'finished 必须与权威结算门控（ADR-127：引擎判终局只留痕）',
  );
  assert.match(
    mirror,
    /\bwinner:\s*authoritativeSettled\s*\?\s*snap\.winner\s*:\s*null,/,
    'winner 只在权威结算后发布',
  );
  assert.doesNotMatch(
    mirror,
    /^\s*finished:\s*snap\.finished,\s*$/m,
    '禁止直出 snap.finished（会提前显示胜负）',
  );
});

test('mirrorSnapshot：引擎 finished 不关决策点/不停搜索（只有权威结算后才关门）', () => {
  assert.match(
    mirror,
    /if \(snap\.finished && authoritativeSettled\) \{\s*\n\s*decisionTracker\.reset\(\);/,
    '引擎单判 finished 不得 reset 决策点',
  );
  const block = mirror.match(/function mirrorSnapshot\([\s\S]*?\n\}/);
  assert.ok(block, 'mirrorSnapshot 必须存在');
  assert.doesNotMatch(
    block[0],
    /if \(snap\.finished\) \{\s*\n\s*decisionTracker\.reset\(\)/,
    '禁止裸 snap.finished 分支停搜索（假终局会把军师整段停死）',
  );
  assert.match(block[0], /else decisionTracker\.notify\('mirror'\);/, '非权威结算继续按状态事件评估');
});

test('openAdvisorJobForDecisionPoint：结束闸只认权威结算，不认 lastSnapshot.finished', () => {
  const block = mirror.match(/function openAdvisorJobForDecisionPoint\([\s\S]*?\n\}/);
  assert.ok(block, 'openAdvisorJobForDecisionPoint 必须存在');
  assert.match(
    block[0],
    /if \(!lastSnapshot \|\| authoritativeSettled\) \{\s*\n\s*stopAdvisorPump\(true\);/,
    '只有权威结算/无快照才停泵',
  );
  assert.doesNotMatch(
    block[0],
    /lastSnapshot\.finished/,
    '不得以引擎自判终局拒绝开新作业',
  );
});
