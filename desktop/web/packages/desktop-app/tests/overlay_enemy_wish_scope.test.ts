/**
 * 2026-12-15 实机两条缺陷回归锁（WIN-cand-75211e8 一局）：
 *
 * ① 敌方施放非愿力强化的共鸣（`et=29` 角色技：光合治愈 7010010）后，敌方技能格仍画
 *    「愿力冲击」格。一队一种共鸣魔术 ⇒ 观测到该侧施放的不是愿力强化即可排除（ADR-313 D4）。
 *    锁：protocolTruthFeed 记录 et=29 按侧观测 → mirror 下发 `wishForbidden` → OverlayRoot
 *    敌方愿力格块以 `wishForbidden !== true` 为闸（透传给浮窗重建路径）。源文本断言
 *    （依赖协议会话/浮窗上下文，headless 跑不到）。
 *
 * ② 阵亡换人窗口（出战槽未知 `activeSlot < 0`）里选中宠（花衣蝶）板行后被追加引擎当前宠
 *    （铠甲虫）的「引擎面（未校准）」4 技 —— 看起来像两只技能合并（`focusScopedFallback`
 *    旧 `slot === activeSlot || activeSlot < 0` 分支把拼装面整面返回）。选槽判定已收敛为
 *    纯函数 `scopeFallbackCells`：行为断言 + 与 `appendComposedCandidateCells` 联动断言。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { appendComposedCandidateCells, scopeFallbackCells } from '../src/overlay/skillCellAppend.ts';
import type { SkillCell } from '../src/overlay/pageModel.ts';

const cell = (name: string, marker: SkillCell['marker'], extra: Partial<SkillCell> = {}): SkillCell => ({
  key: `${marker}|${name}`,
  name,
  iconKey: name,
  type: '',
  marker,
  evidence: marker === 'confirmed' ? 'observed' : 'prior',
  ...extra,
});

const names = (cells: readonly SkillCell[]): string[] => cells.map((c) => c.name);

// ── ② 选槽范围（纯函数）────────────────────────────────────────────────────────

test('scopeFallbackCells：出战槽未知（阵亡换人窗口）不把拼装面整面给选中槽', () => {
  const fallback = [
    cell('虫结阵', 'unknown'),
    cell('风墙', 'unknown'),
    cell('飞断', 'unknown'),
    cell('风隐', 'unknown'),
    cell('愿力冲击', 'extra', { isWishStrike: true }),
  ];
  // 花衣蝶阵亡 → 换人窗口：activeMySlot = -1（出战未知），选中槽仍是 0（花衣蝶）
  assert.deepEqual(scopeFallbackCells('my', 0, -1, true, true, fallback), []);
});

test('scopeFallbackCells：出战槽未知只保留跟随选中精灵的格（随机 / 敌方愿力威胁）', () => {
  const fallback = [
    cell('风墙', 'unknown'),
    cell('毒囊', 'random'),
    cell('愿力冲击', 'extra', { isWishStrike: true, key: 'wish|threat' }),
  ];
  assert.deepEqual(names(scopeFallbackCells('my', 0, -1, true, true, fallback)), ['毒囊']);
  assert.deepEqual(names(scopeFallbackCells('enemy', 0, -1, true, true, fallback)), ['毒囊', '愿力冲击']);
  assert.deepEqual(names(scopeFallbackCells('enemy', 0, -1, true, false, fallback)), ['毒囊']);
  // 回显不一致 ⇒ 空（不拿按别的精灵算出来的数顶上）
  assert.deepEqual(scopeFallbackCells('my', 0, -1, false, true, fallback), []);
});

test('scopeFallbackCells：出战槽命中才整面可用（回显不一致时过滤随机/威胁格）', () => {
  const fallback = [
    cell('虫结阵', 'confirmed'),
    cell('毒囊', 'random'),
    cell('愿力冲击', 'extra', { isWishStrike: true, key: 'wish|threat' }),
  ];
  assert.deepEqual(names(scopeFallbackCells('my', 0, 0, true, true, fallback)), ['虫结阵', '毒囊', '愿力冲击']);
  assert.deepEqual(names(scopeFallbackCells('my', 0, 0, false, true, fallback)), ['虫结阵', '愿力冲击']);
  assert.deepEqual(names(scopeFallbackCells('enemy', 0, 0, true, false, fallback)), ['虫结阵', '毒囊']);
});

test('scopeFallbackCells：场下选中槽（出战槽已知但非选中）沿用只留跟随格', () => {
  const fallback = [cell('风墙', 'unknown'), cell('毒囊', 'random')];
  assert.deepEqual(names(scopeFallbackCells('my', 1, 0, true, true, fallback)), ['毒囊']);
  assert.deepEqual(scopeFallbackCells('my', 1, 0, false, true, fallback), []);
});

test('回归：花衣蝶板行 + 铠甲虫引擎面候选（出战槽未知）不再合并', () => {
  const board = [
    cell('虫结阵', 'confirmed'),
    cell('虫群', 'confirmed'),
    cell('晒太阳', 'confirmed'),
    cell('振翅', 'confirmed'),
  ];
  // 拼装面 = 引擎当前宠（铠甲虫）的「引擎面（未校准）」4 技 + 我方愿力格
  const fallback = [
    cell('虫结阵', 'unknown'),
    cell('风墙', 'unknown'),
    cell('飞断', 'unknown'),
    cell('风隐', 'unknown'),
    cell('愿力冲击', 'extra', { isWishStrike: true }),
  ];
  const candidates = scopeFallbackCells('my', 0, -1, true, true, fallback);
  const out = appendComposedCandidateCells(board, candidates);
  assert.deepEqual(names(out), ['虫结阵', '虫群', '晒太阳', '振翅']);
  assert.equal(
    out.some((c) => c.name === '风墙' || c.name === '飞断' || c.name === '风隐'),
    false,
    '不混入铠甲虫技能',
  );
  assert.equal(
    out.some((c) => c.isWishStrike === true),
    false,
    '出战未确认不凭别的宠 fallback 追加愿力格',
  );
});

// ── ① 敌方共鸣观测 → 愿力格排除（源文本守卫）────────────────────────────────────

const read = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('协议层：et=29 角色技记录按侧共鸣施放（新局清）+ 愿力强化 skill_id 常量', () => {
  const feed = read('../src/lib/protocolTruthFeed.ts');
  assert.match(feed, /export const WISH_RESONANCE_SKILL_ID = 7010020;/);
  assert.match(feed, /if \(e\.et === 29 && e\.skillId != null\) \{/);
  assert.match(feed, /observedResonanceBySide\[resoSide\] = \{ skillId: e\.skillId, name: resoName \};/);
  assert.match(feed, /export function getObservedResonanceMagic\(/);
  const resetStart = feed.indexOf('export function resetClusterMaps');
  assert.ok(resetStart > 0, '找不到 resetClusterMaps');
  assert.match(
    feed.slice(resetStart, resetStart + 4000),
    /observedResonanceBySide\.enemy = null;/,
    '新局/会话重置须清观测到的共鸣施放',
  );
});

test('镜像层：敌方观测到非愿力强化共鸣 ⇒ 下发 wishForbidden', () => {
  const mirror = read('../src/lib/assistantBattleMirror.ts');
  assert.match(mirror, /getObservedResonanceMagic\('enemy'\)/);
  assert.match(
    mirror,
    /const wishForbidden = observedResonance != null && observedResonance\.skillId !== WISH_RESONANCE_SKILL_ID;/,
  );
  assert.match(mirror, /\.\.\.\(wishForbidden \? \{ wishForbidden: true \} : \{\}\),/);
});

test('浮窗层：敌方愿力格块以 wishForbidden 为闸 + 重建路径透传', () => {
  const overlay = read('../src/overlay/OverlayRoot.tsx');
  assert.match(overlay, /if \(s\.enemy\.hasLeaderForm !== true && s\.enemy\.wishForbidden !== true\) \{/);
  assert.match(overlay, /\.\.\.\(obj\.wishForbidden === true \? \{ wishForbidden: true \} : \{\}\),/);
});

test('推断页：旧「activeSlot < 0 整面返回」分支已移除（收敛 scopeFallbackCells）', () => {
  const infer = read('../src/overlay/InferencePage.tsx');
  assert.match(infer, /scopeFallbackCells\(/);
  assert.equal(infer.includes('slot === activeSlot || activeSlot < 0'), false);
});

test('Rust 管线：仅含 et=29 角色技的帧也进 perform 缓存（否测共鸣施放丢失）', () => {
  const pipeline = read('../../../../src-tauri/src/assistant_protocol_capture/pipeline.rs');
  assert.match(
    pipeline,
    /let has_role_skill = events\.iter\(\)\.any\(\|e\| e\.event_type == 29 && e\.skill_id\.is_some\(\)\);/,
  );
  assert.match(pipeline, /\|\| has_role_skill \{/);
});
