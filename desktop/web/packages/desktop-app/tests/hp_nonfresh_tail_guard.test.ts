/**
 * ADR-498 D2 v2 · non-fresh 收束护栏回归：无本回合 hp/energy 真值更新时，收尾 structural 让路
 * 且**保持窗口开着**，挡住下一拍 ⑥ 因 turn 合成键变化触发的全量旧值覆写（防 A→B→A）。
 *
 * 背景（复核 medium）：non-fresh 收束后 truth.roundNo 已 +1 → 下一 poll ⑥ 载荷 turn 变、
 * sig 必变；若窗口已关，⑥ 会把 hpByNameAll 的旧值全量写回、覆盖 step 刚算出的值。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { HP_FLIP_FIXTURE, REAL_NOW, installReplayEnv, loadReplayTicks, tickInvoke } from './replayEnv.ts';

test('ADR-498 D2 v2：non-fresh 收束保持窗口（下一拍 ⑥ 仍 structural 让路）', async (t) => {
  if (!fs.existsSync(HP_FLIP_FIXTURE)) {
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

    const engine = { hp: 514 };
    let currentTick = -1;
    const injections: Array<{ tick: number; structural: boolean; hp: number }> = [];
    mods.feed.registerEngineInjector((payloadJson: string) => {
      const p = JSON.parse(payloadJson);
      const row = (p.sides?.my ?? []).find((r: { name?: string }) => r.name === '花衣蝶');
      const structural = p.structural === true;
      injections.push({ tick: currentTick, structural, hp: Number(row?.hp) });
      if (!structural && row && typeof row.hp === 'number' && row.hp >= 0) engine.hp = row.hp;
      return JSON.stringify({ applied: 1 });
    });
    mods.feed.registerRoundCloseDriver(() => {
      mods.feed.flushEngineTruthNow(false, true);
      // 无 hp/energy 真值更新（non-fresh）
      mods.feed.settlePostStepTruth('桩非 fresh R1', true);
    });

    for (let i = 0; i < ticks.length; i += 1) {
      currentTick = i;
      const tick = ticks[i];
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
      if (i === 1) {
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), false, 'tick1 前无真值 hp 更新（窗口关）');
        mods.feed.applyRoundDecisions([
          { type: 'finalize', roundNoAfterIncrement: 1, reason: 'bothActed' },
        ]);
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), true, 'non-fresh 收束必须保留窗口（开 defer）');
      }
    }

    // 收束后（tick>=2）所有注入都必须 structural（窗口开着，⑥ 全量旧值不得写回）
    const after = injections.filter((x) => x.tick >= 2);
    assert.ok(after.length > 0, 'tick2 应发生注入（验证 ⑥ 被门控）');
    assert.ok(
      after.every((x) => x.structural),
      'non-fresh 收束后下一拍 ⑥ 注入必须仍为 structural（防 turn 合成键触发全量旧值覆写）',
    );
    assert.equal(engine.hp, 514, '引擎 hp 不应被旧真值覆写');
  } finally {
    Date.now = REAL_NOW;
  }
});
