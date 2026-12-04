/**
 * ADR-452 S1 · 视觉零权级回归（L1-020）。
 *
 * 断言：视觉函数只记冲突，**不得**写 truth / `activeDynamicSkills` / `activePetOverride`
 * / 引擎注入。用真实 `protocolTruthFeed` 模块（经 panelReplayHooks 解析 @tauri/@web），
 * 不启动轮询，直接调用视觉入口。
 *
 * 运行：`pnpm -C desktop/web/packages/desktop-app test`
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const storage = new Map<string, string>();
const localStorageStub = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => storage.set(k, String(v)),
  removeItem: (k: string) => storage.delete(k),
  clear: () => storage.clear(),
};
(globalThis as any).localStorage = localStorageStub;
(globalThis as any).window = { localStorage: localStorageStub };

test('S1 视觉零权级：noteVisual* 只记冲突，不写 truth / 动态技能 / override', async () => {
  // @tauri/@web 模块解析钩子必须在加载真值模块之前注册。
  await import('./panelReplayHooks.mjs');
  const { loadModules } = await import('./panelReplayHarness.ts');
  const mods = await loadModules();
  const feed = mods.feed;

  const before = JSON.stringify(feed.getProtocolTruth());

  // 视觉出战（旧 ADR-258 路径）
  const visualActive = feed.noteVisualActivePet('my', '迪莫');
  // 视觉技能面（旧 ADR-258 路径）
  feed.noteVisualSkillFace('迪莫', [7000001, 7000002, 7000003, 7000004]);
  // 视觉 7 技锁面（旧 ADR-163/258 路径）
  feed.noteVisionSevenSkillFace('迪莫', [7000001, 7000002, 7000003, 7000004, 7000005, 7000006, 7000007]);
  // noteActivePet 的视觉分支（旧 poller 补写路径）
  feed.noteActivePet('my', '迪莫', { deriveSwitch: false, source: 'visual' });

  const after = JSON.stringify(feed.getProtocolTruth());
  assert.equal(after, before, '视觉入口不得改 truth');
  assert.equal(visualActive, false, '视觉出战不得声称已确认');
  assert.deepEqual(
    feed.getProtocolActiveDynamicSkills('my'),
    { name: '', ids: [] },
    '视觉技能面不得写 activeDynamicSkills',
  );
  assert.equal(feed.isVisualSkillFaceActive('my'), false, '视觉技能面不再有显示权级');
});

test('S2-c 快照投影：名单/出战/阵亡/HP 只读 Rust 快照', async () => {
  await import('./panelReplayHooks.mjs');
  const { loadModules } = await import('./panelReplayHarness.ts');
  const feed = await loadModules().then((m: any) => m.feed);
  const empty = { slot: 0, pet: null };
  const snap = {
    schemaVersion: 3,
    epoch: 1,
    roster: [],
    slots: {
      my: [
        { slot: 0, pet: { name: '甲', form: '形态甲' } },
        { slot: 1, pet: { name: '乙' } },
        { slot: 2, pet: null },
        { slot: 3, pet: null },
        { slot: 4, pet: null },
        { slot: 5, pet: null },
      ],
      enemy: [empty, empty, empty, empty, empty, empty],
    },
    active: {
      my: { pet: '乙', confirmed: true, source: 'on_field', evidence: 'on_field', slot: 1, atUsec: 2_000_000 },
      enemy: { pet: '', confirmed: false, source: 'none' },
    },
    deaths: [{ pet: '甲', side: 'my', kind: 'death_atom' }],
    hp: [{ side: 'my', pet: '乙', hp: 300, hpMax: 400 }],
    turns: [],
    currentTurn: 2,
    skillFaces: [],
    visionConflicts: [],
    deathUnconfirmed: [],
    conflicts: [],
  };
  const projected = feed.projectSideTruth(snap, null, 'my', (n: string) => n);
  assert.deepEqual(projected.rosterNames, ['甲', '乙', '', '', '', '']);
  assert.equal(projected.activeName, '乙');
  assert.equal(projected.activeSlot, 1);
  assert.deepEqual(projected.hpByName['乙'], { hp: 300, hpMax: 400 });
  assert.equal(projected.activeCluster, 0);
});
