/**
 * 待选界面检测器 + ②a 素材采集单测（ADR-110 · CORR-RECOG-024 四类角色口径）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/selection-ui-detector.test.ts
 *
 * 覆盖：
 * - buttonSampleList：battle/battle7 双场景 id、缺候选剔除与 candidateCount、全缺 → null（③判定）；
 * - avatarMaterialList：②a 场景驱动小头像（首发 12 / 战斗 2），/avatar/i 配置驱动；
 * - stateMaterialList：②a 状态驱动（换人卡 jini / 共鸣魔法），**按钮一律排除**、skill 无素材；
 * - SelectionUiTracker.trackFrame：头像边沿+驻留采集、状态素材边沿+驻留节流、
 *   连续 2 次确认、失败保持态、reset、缺按钮标定跳过。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测；模块零运行时依赖，DI 注入）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SELECTION_CONFIRM_N,
  SELECTION_STEADY_INTERVAL_MS,
  SelectionUiTracker,
  avatarMaterialList,
  buttonSampleList,
  captureSceneSegment,
  stateMaterialList,
  type ButtonStatesLike,
  type RegionLike,
  type SelectionUiDeps,
} from '../../desktop-app/src/lib/selectionUiDetector.ts';

const R = (id: string, scene: string): RegionLike => ({
  id,
  scene,
  ratio: { top_ratio: 0.88, left_ratio: 0.88, width_ratio: 0.03, height_ratio: 0.06 },
});

/** 双场景按钮 + 三类素材的典型区域集。 */
function fullRegions(): RegionLike[] {
  return [
    // ③按钮（判定用，永不落盘）
    R('replace_button', 'battle'),
    R('Skill_button', 'battle'),
    R('Backpack(Resonant_Magic)_button', 'battle'),
    R('escape_button', 'battle'),
    R('battle7_replace_button', 'battle_7skills'),
    R('battle7_Skill_button', 'battle_7skills'),
    R('battle7_Backpack(Resonant_Magic)_button', 'battle_7skills'),
    R('battle7_escape_button', 'battle_7skills'),
    // ②a 场景驱动小头像
    ...[1, 2, 3, 4, 5, 6].map((n) => R(`left_pet_${n}_avatar`, 'lineup_selection')),
    ...[1, 2, 3, 4, 5, 6].map((n) => R(`right_pet_${n}_avatar`, 'lineup_selection')),
    R('ally_pet_avatar', 'battle'),
    R('enemy_pet_avatar', 'battle'),
    R('battle7_ally_pet_avatar', 'battle_7skills'),
    R('battle7_enemy_pet_avatar', 'battle_7skills'),
    // ②a 状态驱动选项
    ...[1, 2, 3, 4, 5].map((n) => R(`jini_to_be_deployed_${n}`, 'battle')),
    ...[1, 2, 3, 4, 5].map((n) => R(`battle7_jini_to_be_deployed_${n}`, 'battle_7skills')),
    R('Resonant_Magic_1_2', 'battle'),
    R('battle7_Resonant_Magic_1', 'battle_7skills'),
    // ①横幅（推进回合，非素材）
    R('ally_skill_banner', 'battle'),
    R('fainted_notice', 'battle'),
  ];
}

test('buttonSampleList：battle 场景候选 3 + 参照 1，battle7 取前缀 id', () => {
  const s = buttonSampleList(fullRegions(), 'battle');
  assert.ok(s);
  assert.equal(s.candidateCount, 3);
  assert.deepEqual(
    s.items.map((i) => i.id),
    ['replace_button', 'Skill_button', 'Backpack(Resonant_Magic)_button', 'escape_button'],
  );
  const s7 = buttonSampleList(fullRegions(), 'battle_7skills');
  assert.ok(s7);
  assert.deepEqual(
    s7.items.map((i) => i.id),
    [
      'battle7_replace_button',
      'battle7_Skill_button',
      'battle7_Backpack(Resonant_Magic)_button',
      'battle7_escape_button',
    ],
  );
});

test('avatarMaterialList：首发场景 12 头像、战斗场景 2 头像（/avatar/i 配置驱动）', () => {
  assert.equal(avatarMaterialList(fullRegions(), 'lineup_selection').length, 12);
  const battle = avatarMaterialList(fullRegions(), 'battle').map((i) => i.id);
  assert.deepEqual(battle, ['ally_pet_avatar', 'enemy_pet_avatar']);
  const b7 = avatarMaterialList(fullRegions(), 'battle_7skills').map((i) => i.id);
  assert.deepEqual(b7, ['battle7_ally_pet_avatar', 'battle7_enemy_pet_avatar']);
});

test('stateMaterialList：换人卡 jini、共鸣魔法；按钮一律排除；skill 无素材', () => {
  const jini = stateMaterialList(fullRegions(), 'battle', 'replace').map((i) => i.id);
  assert.deepEqual(jini, [1, 2, 3, 4, 5].map((n) => `jini_to_be_deployed_${n}`));
  const magic = stateMaterialList(fullRegions(), 'battle', 'backpack').map((i) => i.id);
  // `Backpack(Resonant_Magic)_button` 含 resonant_magic 但必须被按钮过滤拒收。
  assert.deepEqual(magic, ['Resonant_Magic_1_2']);
  assert.equal(stateMaterialList(fullRegions(), 'battle', 'skill').length, 0);
});

test('captureSceneSegment：素材文件名 scene 段 = 场景名', () => {
  assert.equal(captureSceneSegment('battle'), 'battle');
  assert.equal(captureSceneSegment('lineup_selection'), 'lineup_selection');
});

/** 亮态样本（activeIdx 已是 Rust 判定产物：0=replace 1=skill 2=backpack）。 */
const states = (activeIdx: number | null, n = 4): ButtonStatesLike => ({
  activeIndex: activeIdx,
  tookMs: 8,
  buttons: Array.from({ length: n }, (_, i) => ({
    id: `b${i}`,
    meanLuma: i === activeIdx ? 150 : 125,
    sampled: true,
    centerMeanLuma: i === activeIdx ? 120 : 165,
    centerWhiteFrac: i === activeIdx ? 0.25 : 0.62,
  })),
});

interface Harness {
  tracker: SelectionUiTracker;
  captures: Array<{ ids: string[]; scene: string }>;
  logs: string[];
  setNow: (t: number) => void;
}

function harness(sampleSeq: Array<number | null | Error>): Harness {
  const captures: Array<{ ids: string[]; scene: string }> = [];
  const logs: string[] = [];
  let now = 0;
  let cursor = 0;
  const deps: SelectionUiDeps = {
    sampleButtons: async () => {
      const cur = sampleSeq[Math.min(cursor, sampleSeq.length - 1)];
      cursor += 1;
      if (cur instanceof Error) throw cur;
      return states(cur);
    },
    captureRegions: async (args) => {
      captures.push({ ids: args.ids, scene: args.scene });
      return { count: args.ids.length };
    },
    now: () => now,
    log: (m) => logs.push(m),
  };
  return {
    tracker: new SelectionUiTracker(deps),
    captures,
    logs,
    setNow: (t) => {
      now = t;
    },
  };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const PN = 'nrc-win64-shipping';

test('tracker：战斗帧头像边沿采集 + 状态素材（replace→jini，不采按钮）', async () => {
  const h = harness([0, 0]);
  const regions = fullRegions();
  await h.tracker.trackFrame(PN, 'battle', regions); // 头像边沿 + 首个 replace 样本（未确认）
  await h.tracker.trackFrame(PN, 'battle', regions); // 第 2 次 → 确认 replace → jini 采集
  await flush();
  assert.equal(h.tracker.currentMode, 'replace');
  const avatarCap = h.captures.find((c) => c.ids.includes('ally_pet_avatar'));
  assert.ok(avatarCap, '战斗头像已采集');
  assert.equal(avatarCap.scene, 'battle');
  const jiniCap = h.captures.find((c) => c.ids.some((x) => x.startsWith('jini_to_be_deployed')));
  assert.ok(jiniCap, '换人卡已采集');
  assert.ok(
    !h.captures.some((c) => c.ids.some((x) => /button/i.test(x))),
    '按钮永不入素材流',
  );
});

test('tracker：首发场景 12 头像采集 + 驻留节流', async () => {
  const h = harness([null, null, null, null]);
  const regions = fullRegions();
  const step = () => h.tracker.trackFrame(PN, 'lineup_selection', regions);
  await step();
  await flush();
  assert.equal(h.captures.length, 1, '场景边沿采集 1 次');
  assert.equal(h.captures[0].ids.length, 12);
  assert.equal(h.captures[0].scene, 'lineup_selection');
  h.setNow(1000);
  await step();
  await flush();
  assert.equal(h.captures.length, 1, '8s 内驻留不重采');
  h.setNow(1000 + SELECTION_STEADY_INTERVAL_MS + 1);
  await step();
  await flush();
  assert.equal(h.captures.length, 2, '到期再采');
  h.setNow(20000);
  await step(); // 场景未变（lineup→lineup）不触发边沿
  await step();
  await flush();
  assert.ok(h.captures.length <= 3);
});

test('tracker：连续 2 次确认防抖（单次抖动不翻转）', async () => {
  assert.equal(SELECTION_CONFIRM_N, 2);
  const h = harness([0, 1, 0]);
  const regions = fullRegions();
  for (let i = 0; i < 3; i += 1) await h.tracker.trackFrame(PN, 'battle', regions);
  assert.equal(h.tracker.currentMode, null, 'A B A 抖动永不满足连续 2 次');
});

test('tracker：状态素材驻留节流 + skill 无素材', async () => {
  const h = harness([2, 2, 2, 2, 1, 1, 1, 1]);
  const regions = fullRegions();
  const step = () => h.tracker.trackFrame(PN, 'battle', regions);
  await step();
  h.setNow(1000);
  await step(); // backpack 边沿 → 共鸣魔法采集
  await flush();
  const magicCap = h.captures.filter((c) => c.ids.some((x) => /resonant_magic/i.test(x) && !/button/i.test(x)));
  assert.equal(magicCap.length, 1);
  h.setNow(4000);
  await step(); // 驻留 < 8s 不采
  h.setNow(1000 + SELECTION_STEADY_INTERVAL_MS + 1);
  await step(); // 到期再采
  await flush();
  assert.equal(
    h.captures.filter((c) => c.ids.some((x) => /resonant_magic/i.test(x) && !/button/i.test(x))).length,
    2,
  );
  h.setNow(20000);
  await step(); // 切 skill 样本 1
  await step(); // 样本 2 → 确认 skill
  await flush();
  const jiniCaps = h.captures.filter((c) => c.ids.some((x) => x.startsWith('jini_to_be_deployed')));
  assert.equal(jiniCaps.length, 0, 'skill 模式无状态素材采集');
  assert.equal(
    h.captures.filter((c) => c.ids.some((x) => /resonant_magic/i.test(x) && !/button/i.test(x))).length,
    2,
    'skill 驻留不再追加共鸣魔法采集',
  );
});

test('tracker：采样失败保持确认态且去重留痕；reset 复位', async () => {
  const h = harness([0, 0, new Error('win lost'), new Error('win lost'), 0]);
  const regions = fullRegions();
  for (let i = 0; i < 4; i += 1) await h.tracker.trackFrame(PN, 'battle', regions);
  assert.equal(h.tracker.currentMode, 'replace', '失败样本不动确认态');
  assert.equal(h.logs.filter((l) => l.includes('采样失败')).length, 1);
  h.tracker.reset();
  assert.equal(h.tracker.currentMode, null);
});

test('tracker：缺按钮标定 → 跳过且只留痕一次', async () => {
  const h = harness([0, 0]);
  const regions = [R('jini_to_be_deployed_1', 'battle')];
  await h.tracker.trackFrame(PN, 'battle', regions);
  await h.tracker.trackFrame(PN, 'battle', regions);
  assert.equal(h.tracker.currentMode, null);
  assert.equal(h.logs.filter((l) => l.includes('跳过按钮态检测')).length, 1);
});
