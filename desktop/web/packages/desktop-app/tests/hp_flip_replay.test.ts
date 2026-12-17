/**
 * ADR-498 D1 · hp 写者收口回归：131a battleAttr 直读不得覆盖 1324 hp_after。
 *
 * 背景：poll() 里旧的「131a battleAttr[25] 直读」块每次 poll 用最近一次 131a
 * 缓存写 `hpByNameAll`，会把「1324 hp_after」已写入的新值盖回旧值（实机 ~3s 周期
 * A→B→A：局2 邪眼巨魔 410↔320；局1 恶魔红钻 0↔83 等）。
 *
 * 本测试重放局 2 账本 ticks（panel_replay 产出切片，前 18 tick）走真实 protocolTruthFeed
 * 轮询链，断言 `getProtocolTruth().<side>.hpByName[宠].hp` 的值序列只反映 1324 伤害真值：
 * - 邪眼巨魔：320 → 185（旧块在时序列会多出旧 131a 值 410 → 断言红）；
 * - 花衣蝶：372（旧块在时多出旧 131a 值 514）。
 *
 * 说明：回放 harness 的 `assistant_battle_truth_snapshot` 桩返回 null（ticks 不含该命令），
 * 因此本回放里 hp 的合法来源只剩 1324 同步块 —— 恰好是「直读退役后」应见的形态。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { HP_FLIP_FIXTURE, REAL_NOW, installReplayEnv, loadReplayTicks, tickInvoke } from './replayEnv.ts';

test('ADR-498 D1：hp 只随协议伤害真值走（battleAttr 直读已退役）', async (t) => {
  if (!fs.existsSync(HP_FLIP_FIXTURE)) {
    // 夹具（ledger ticks jsonl）不随公开仓导出（sync_public strip `*.jsonl`）⇒ 公开树 skip，
    // 与 panelTruthReplay.test.ts 的「无 fixture 即 skip」同口径。
    t.skip('无 fixture（hpFlipReplay 账本 ticks 不随公开仓导出）');
    return;
  }
  try {
    installReplayEnv();
    await import('./panelReplayHooks.mjs');
    const harness = await import('./panelReplayHarness.ts');
    const mods = await harness.loadModules();
    mods.feed.ensureProtocolTruthFeed();
    mods.feed.stopProtocolTruthFeed();
    await new Promise((r) => setTimeout(r, 300));

    const ticks = loadReplayTicks(HP_FLIP_FIXTURE);

    const seq: Record<string, number[]> = { 'enemy|邪眼巨魔': [], 'my|花衣蝶': [] };
    for (const tick of ticks) {
      (globalThis as any).__PANEL_REPLAY_NOW = Math.floor((tick.tWallUs ?? 0) / 1000);
      (globalThis as any).__PANEL_REPLAY_INVOKE = tickInvoke(tick.answers ?? {});
      for (const p of tick.payloads ?? []) {
        try {
          mods.seam.applyProtocolFeed(p);
        } catch {
          /* 与 live 一致：单帧异常不中断会话 */
        }
      }
      await mods.feed.pollProtocolTruthNow();
      const tr = mods.feed.getProtocolTruth();
      for (const [key, side, name] of [
        ['enemy|邪眼巨魔', 'enemy', '邪眼巨魔'],
        ['my|花衣蝶', 'my', '花衣蝶'],
      ] as Array<[string, 'my' | 'enemy', string]>) {
        const v = tr[side]?.hpByName?.[name]?.hp;
        if (typeof v === 'number' && seq[key][seq[key].length - 1] !== v) seq[key].push(v);
      }
    }

    // 旧「131a battleAttr 直读」块在时：邪眼巨魔序列会是 [410, 320, 185]（410=旧 131a 缓存），
    // 花衣蝶会是 [514, 372]。收口后 hp 只来自 1324 hp_after。
    assert.deepEqual(seq['enemy|邪眼巨魔'], [320, 185], '邪眼巨魔 hp 序列应只含协议伤害真值');
    assert.deepEqual(seq['my|花衣蝶'], [372], '花衣蝶 hp 序列应只含协议伤害真值');
  } finally {
    Date.now = REAL_NOW;
  }
});
