/**
 * ADR-498 D2 · 快照 hp 变更开窗回归（首轮 roundNo=0 期间的快照独有 hp 变化）。
 *
 * 背景（复核 medium）：旧实现用 `truth.roundNo > 0` 作为快照 hp 变更开窗门槛，但
 * `truth.roundNo` 只在首次收束后才 +1 ⇒ 第一回合（roundNo 恒 0）期间仅经 Rust 快照观察到
 * 的 hp 变化（battle_attr/130c-only，如治疗/吸血/状态 tick）不开窗 ⇒ ⑥ 全量写入 → R1
 * step 双扣。现改为「快照 hp 相对上一次快照值变化即开窗；首见（开局播种）不入窗」。
 *
 * 本测试重放局 2 账本 ticks 0..4（R1 尚未收束，roundNo 恒 0），注入快照回答：
 * - tick 3 首见 hp=514（开局播种）→ 不开窗，全量注入写 514（初始校准不受影响）；
 * - tick 4 快照 hp 变化 500 → 开窗，窗口内注入必须降级 structural（不得提前全量写 500）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { HP_FLIP_FIXTURE, REAL_NOW, installReplayEnv, loadReplayTicks, tickInvoke } from './replayEnv.ts';

test('ADR-498 D2：首次快照不开窗；R1 快照 hp 变化开窗且注入降级 structural', async (t) => {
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

    const ticks = loadReplayTicks(HP_FLIP_FIXTURE).slice(0, 5);

    let currentTick = -1;
    const injections: Array<{ tick: number; structural: boolean; hp: number }> = [];
    mods.feed.registerEngineInjector((payloadJson: string) => {
      const p = JSON.parse(payloadJson);
      const row = (p.sides?.my ?? []).find((r: { name?: string }) => r.name === '花衣蝶');
      injections.push({ tick: currentTick, structural: p.structural === true, hp: Number(row?.hp) });
      return JSON.stringify({ applied: 1 });
    });

    const snapJson = (hp: number): string =>
      JSON.stringify({
        epoch: 1,
        roster: [],
        slots: { my: [], enemy: [] },
        unanchored: [],
        active: { my: null, enemy: null },
        deaths: [],
        hp: [{ side: 'my', pet: '花衣蝶', hp, hpMax: 514 }],
        turns: [],
        currentTurn: null,
        skillFaces: [],
        deathUnconfirmed: [],
        conflicts: [],
      });
    const overrides: Record<number, string> = { 3: snapJson(514), 4: snapJson(500) };

    for (let i = 0; i < ticks.length; i += 1) {
      currentTick = i;
      const tick = ticks[i];
      (globalThis as any).__PANEL_REPLAY_NOW = Math.floor((tick.tWallUs ?? 0) / 1000);
      const base = tickInvoke(tick.answers ?? {});
      (globalThis as any).__PANEL_REPLAY_INVOKE = (cmd: string) => {
        if (overrides[i] && cmd === 'assistant_battle_truth_snapshot') return overrides[i];
        return base(cmd);
      };
      for (const p of tick.payloads ?? []) {
        try {
          mods.seam.applyProtocolFeed(p);
        } catch {
          /* 与 live 一致：单帧异常不中断会话 */
        }
      }
      await mods.feed.pollProtocolTruthNow();

      if (i === 3) {
        assert.equal(mods.feed.getProtocolTruth().roundNo, 0, 'tick 3 应仍 R1 前（roundNo=0）');
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), false, '首次快照（开局播种）不得开窗');
      }
      if (i === 4) {
        assert.equal(mods.feed.getProtocolTruth().roundNo, 0, 'tick 4 仍 roundNo=0（R1 未收束）');
        assert.equal(mods.feed.isHpEnergyAheadOfStep(), true, 'R1 回合内快照 hp 变化必须开窗');
      }
    }

    // 首次快照后允许全量写入初始值（初始校准）；窗口开启后不得非 structural 写 hp=500。
    assert.ok(
      injections.some((x) => x.tick <= 3 && !x.structural && x.hp === 514),
      '首次快照（开局播种）应允许全量写入 hp=514（初始校准）',
    );
    assert.ok(
      !injections.some((x) => !x.structural && x.hp === 500),
      'R1 快照 hp 变化（500）后注入必须降级 structural（不得提前全量写 hp）',
    );
  } finally {
    Date.now = REAL_NOW;
  }
});
