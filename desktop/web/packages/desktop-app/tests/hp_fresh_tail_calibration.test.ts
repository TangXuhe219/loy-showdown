/**
 * ADR-498 D2 v2 · 收束尾 freshness 校准回归：引擎自算与协议不一致时，step 后必须把引擎
 * 校准回协议真值（防「引擎 hp 长期滞后 ⇒ 军师在错误 hp/能量上下棋」实机回归）。
 *
 * 背景（WIN-cand-7f32c7f 实机一局，2026-12-17）：引擎 step 自算与协议真值 20/22 回合失配
 * （灼烧/引燃/寒风吹等状态与伤害模型差异，HP 中位偏差 54、最大 236）。旧 D2「等引擎==协议
 * 才对清窗」会把真值回灌卡住（仅每 2 次保留兜底释放），军师多数决策看到错误 hp/能量。
 * D2 v2 改为：pre-step structural 不提前写 → step → 本回合真值有更新（fresh）即全量回灌
 * 协议值校准引擎；无更新才 structural 让路。
 *
 * 本测试用桩引擎在 step 时故意扣错伤害（-297，复刻实机引燃偏差 391→94 vs 协议 391→235），
 * 断言：step 后尾收口把引擎校准到协议真值 372（旧门控会卡在 217）；且 step 前未提前写 hp。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { HP_FLIP_FIXTURE, REAL_NOW, installReplayEnv, loadReplayTicks, tickInvoke } from './replayEnv.ts';

test('ADR-498 D2 v2：引擎 step 偏差时收束尾按 fresh 真值校准（不卡在错误 hp）', async (t) => {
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

    let closeStepCount = 0;
    mods.feed.registerRoundCloseDriver(() => {
      // pre-step structural 让位（引擎从自己上回合后状态起算）
      mods.feed.flushEngineTruthNow(false, true);
      // 桩引擎 step：故意算错伤害（297 vs 协议 142）——复刻实机引擎模型偏差
      engine.hp = Math.max(0, engine.hp - 297);
      if (engineSeq[engineSeq.length - 1] !== engine.hp) engineSeq.push(engine.hp);
      closeStepCount += 1;
      // freshness 收口（D2 v2）：本回合有真值更新 ⇒ 清窗 + 全量回灌真值校准引擎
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
      if (i === 6) {
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), true, '1324 hp 真值写入后窗口应开启');
        closing = true;
        mods.feed.applyRoundDecisions([
          { type: 'finalize', roundNoAfterIncrement: 2, reason: 'bothActed' },
        ]);
        closing = false;
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), false, 'fresh 收口清窗后窗口应关闭');
      }
    }

    assert.equal(closeStepCount, 1, '桩收束驱动应被 finalize 触发一次');
    // 旧 D2 门控：引擎 217 vs 协议 372 未对齐 ⇒ 保留窗口、不校准，引擎停在 217。
    // D2 v2：fresh 真值回灌把引擎校准到协议值 372；序列 [514,217,372] 无精确回跳对。
    assert.equal(engine.hp, 372, '收束尾必须把引擎 hp 校准回协议真值 372（不得停在错误值 217）');
    assert.deepEqual(engineSeq, [514, 217, 372], '引擎序列应为 上回合后 514 → step 偏差值 → 校准 372');
    assert.ok(
      !injections.some((x) => !x.closing && x.tick <= 6 && !x.structural && x.hp >= 0),
      'step 前不得提前全量写入 hp 真值（必须 structural 让位）',
    );
    assert.ok(
      injections.some((x) => x.closing && !x.structural && x.hp === 372),
      '收束尾应出现 step 后的全量校准注入（hp=372）',
    );
  } finally {
    Date.now = REAL_NOW;
  }
});
