/**
 * ADR-498 D2 v2 · 批内多 finalize 回归：同批非末次收束不得做 hp/energy fresh 回灌。
 *
 * 背景（复核 high）：boundary 漏帧跳步可一次返回多个 finalize；若首个收束就 fresh 全量
 * 回灌（协议真值可能已含后续回合终态），后续 step 会在终态值上再结算 ⇒ 双扣。修复：
 * RoundCloseInfo.batchLast 透传；settlePostStepTruth(..., allowFresh=false) 只做 structural
 * 并保留窗口，待本批末次收束统一 fresh 校准。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { HP_FLIP_FIXTURE, REAL_NOW, installReplayEnv, loadReplayTicks, tickInvoke } from './replayEnv.ts';

test('ADR-498 D2 v2：批内非末次收束暂不校准（batchLast=false），末次收束 fresh 校准', async (t) => {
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

    const engine = { hp: 514, energy: 10 };
    let currentTick = -1;
    let activeClose = 0;
    let closeCount = 0;
    const injections: Array<{ tick: number; close: number; structural: boolean; hp: number }> = [];
    mods.feed.registerEngineInjector((payloadJson: string) => {
      const p = JSON.parse(payloadJson);
      const row = (p.sides?.my ?? []).find((r: { name?: string }) => r.name === '花衣蝶');
      const structural = p.structural === true;
      injections.push({ tick: currentTick, close: activeClose, structural, hp: Number(row?.hp) });
      if (!structural && row && typeof row.hp === 'number' && row.hp >= 0) {
        engine.hp = row.hp;
        if (typeof row.energy === 'number') engine.energy = row.energy;
      }
      return JSON.stringify({ applied: 1 });
    });

    const batchLastSeen: boolean[] = [];
    mods.feed.registerRoundCloseDriver((info: any) => {
      closeCount += 1;
      activeClose = closeCount;
      mods.feed.flushEngineTruthNow(false, true);
      for (const a of [...(info.my ?? []), ...(info.enemy ?? [])]) {
        const m = String(a.text ?? '').match(/花衣蝶 受到 (\d+) 伤害/);
        if (m) engine.hp = Math.max(0, engine.hp - Number(m[1]));
      }
      batchLastSeen.push(info.batchLast !== false);
      mods.feed.settlePostStepTruth(`桩批 R${info.round}`, info.batchLast !== false);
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
      if (i === 6) {
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), true, '1324 hp 真值写入后窗口应开启');
        // 同批两个 finalize（模拟 boundary 跳步连收）
        mods.feed.applyRoundDecisions([
          { type: 'finalize', roundNoAfterIncrement: 1, reason: 'boundaryForce' },
          { type: 'finalize', roundNoAfterIncrement: 2, reason: 'bothActed' },
        ]);
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), false, '末次收束 fresh 校准后应清窗');
        activeClose = 0;
      }
    }

    assert.deepEqual(batchLastSeen, [false, true], 'batchLast 应依次为 false（非末次）/ true（末次）');
    // 非末次收束（closing=1）不得出现非 structural 的 hp 回灌（防提前写入终态值）
    assert.ok(
      !injections.some((x) => x.close === 1 && !x.structural && x.hp >= 0),
      `批内首个收束（batchLast=false）不得做 hp 全量回灌（必须 structural 留待末次）；offenders=${JSON.stringify(
        injections.filter((x) => x.close === 1 && !x.structural && x.hp >= 0),
      )}`,
    );
    // 末次收束（close=2）应 fresh 校准：全量回灌真值 372 + 清窗
    assert.ok(
      injections.some((x) => x.close === 2 && !x.structural && x.hp === 372),
      '批内末次收束（batchLast=true）应 fresh 全量校准 hp=372',
    );
    assert.equal(engine.hp, 372, '引擎 hp 应为末次校准后的协议真值 372');
  } finally {
    Date.now = REAL_NOW;
  }
});
