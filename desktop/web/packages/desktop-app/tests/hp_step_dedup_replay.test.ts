/**
 * ADR-498 D2 · 「回合内 hp/energy 真值不提前写入引擎」回放回归（收束 step 不双扣）。
 *
 * 背景（机制 A，实机局2 20:35:13 取证）：1324 同步块在回合收束前已把本回合结算 hp
 * （花衣蝶 514→372）写进真值；poll ⑥ 全量真值注入把 372 写进引擎，随后收束驱动
 * `stepEngineBoth` 按同回合动作（吹火 142）再结算一次 → 引擎 230（双扣）→ 下一次全量
 * 注入写回 372 ⇒ 引擎指纹 A→B→A。
 *
 * 本测试重放局 2 账本 ticks，用桩引擎（只维护花衣蝶 hp/energy：全量注入写值、structural
 * 注入让位）与桩收束驱动（对应 poller 的 hp 相关语义：pre-step structural 让位 → step 按
 * 本回合真实伤害扣血 → 尾部 structural 让路 → 清窗）还原该链，断言引擎 hp 序列无回跳：
 * - 修复后：[514, 372]（step 单扣 142，且 = 协议真值）；
 * - 旧行为（窗口内注入未降级）：[514, 372, 230, 372] ⇒ 断言红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { HP_FLIP_FIXTURE, REAL_NOW, installReplayEnv, loadReplayTicks, tickInvoke } from './replayEnv.ts';

test('ADR-498 D2：回合内 hp 真值不提前写引擎（step 不双扣，无 A→B→A 回跳）', async (t) => {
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

    // 桩引擎：只盯「花衣蝶」hp/energy。全量注入写 hp/energy；structural 注入让位
    // （假杀恢复与本回归无关，不模拟）。
    const engine = { hp: 514, energy: 10 };
    const engineSeq: number[] = [engine.hp];
    let currentTick = -1;
    let closing = false;
    const injections: Array<{ tick: number; closing: boolean; structural: boolean; hp: number }> = [];
    mods.feed.registerEngineInjector((payloadJson: string) => {
      const p = JSON.parse(payloadJson);
      const row = (p.sides?.my ?? []).find((r: { name?: string }) => r.name === '花衣蝶');
      const structural = p.structural === true;
      injections.push({ tick: currentTick, closing, structural, hp: Number(row?.hp) });
      if (!structural && row && typeof row.hp === 'number' && row.hp >= 0) {
        engine.hp = row.hp;
        if (typeof row.energy === 'number') engine.energy = row.energy;
        if (engineSeq[engineSeq.length - 1] !== engine.hp) engineSeq.push(engine.hp);
      }
      return JSON.stringify({ applied: 1 });
    });

    // 桩收束驱动（对应 poller driveEngineFromClosedRound 的 hp 相关语义，ADR-498 D2 v2）：
    // pre-step structural 让位 → step 按本回合真实伤害扣血（引擎从自己上回合后状态起算）
    // → freshness 收口：本回合真值有更新（窗口开）⇒ 清窗 + 全量回灌真值（校准引擎）；
    // 无更新 ⇒ structural 让路。
    let closeStepCount = 0;
    mods.feed.registerRoundCloseDriver((info: any) => {
      mods.feed.flushEngineTruthNow(false, true);
      for (const a of [...(info.my ?? []), ...(info.enemy ?? [])]) {
        const m = String(a.text ?? '').match(/花衣蝶 受到 (\d+) 伤害/);
        if (!m) continue;
        engine.hp = Math.max(0, engine.hp - Number(m[1]));
        if (engineSeq[engineSeq.length - 1] !== engine.hp) engineSeq.push(engine.hp);
      }
      closeStepCount += 1;
      if (mods.feed.isHpEnergyAheadOfStep()) {
        mods.feed.noteEngineRoundStepped();
        mods.feed.flushEngineTruthNow(true);
      } else {
        mods.feed.flushEngineTruthNow(true, true);
      }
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
      // 局2 R2 收束时刻（实机 20:35:13.807，落在 tick 6 与 7 之间）：触发 finalize 收束。
      if (i === 6) {
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), true, '1324 hp 真值写入后窗口应开启');
        closing = true;
        mods.feed.applyRoundDecisions([
          { type: 'finalize', roundNoAfterIncrement: 2, reason: 'bothActed' },
        ]);
        closing = false;
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), false, 'step 收尾清窗后窗口应关闭');
      }
    }

    assert.equal(closeStepCount, 1, '桩收束驱动应被 finalize 触发一次');
    // 旧行为：tick 5/6 全量注入先把 372 写进引擎 → step 再扣 142 → 230 → 后续全量回灌 372
    // ⇒ [514, 372, 230, 372] 出现 A→B→A 回跳。修复后：窗口内注入只发 structural，引擎保持
    // 上回合后 514 → step 扣 142 → 372（=协议真值），此后无回跳。
    assert.deepEqual(engineSeq, [514, 372], '引擎 hp 应只走 514→372（step 单扣），不得双扣回跳');
    assert.ok(
      !injections.some((x) => !x.closing && x.tick <= 6 && !x.structural && x.hp >= 0),
      '收束 step 前（tick 5/6 1324 更新后）不得把 hp 真值提前全量写入引擎（必须降级 structural）',
    );
    assert.ok(
      injections.some((x) => x.closing && !x.structural && x.hp === 372),
      '收束尾 freshness 收口应在 step 后全量回灌真值 372（引擎校准）',
    );
  } finally {
    Date.now = REAL_NOW;
  }
});
