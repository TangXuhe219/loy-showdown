/**
 * 2026-12-23 实机回归锁（ADR-514 修）：敌方观测技能后使用率预估技能全消失。
 *
 * 定因链：敌方 `useProtoSkills` 整面替换为协议面 → DTO skills 只剩观测技 →
 * 显示层「引擎先验面」被 `skillsSource !== 'protocol'` 跳过、其余级键 miss → 格子只剩观测技。
 * 修法（显示层附带通道）：mirror 在敌方协议面整面替换时附带 `priorSkillNames`（引擎先验面
 * 中不在协议面、非占位的正名技），OverlayRoot 在「常见配装」之后新增兜底桶消费之，不压前面来源。
 *
 * 源文本断言（依赖协议会话/浮窗上下文，headless 跑不到整链）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const overlay = readFileSync(
  new URL('../src/overlay/OverlayRoot.tsx', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

function sliceBetween(src: string, fromMarker: string, endMarker: string): string {
  const start = src.indexOf(fromMarker);
  assert.ok(start >= 0, `找不到起点 ${fromMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, `找不到终点 ${endMarker}`);
  return src.slice(start, end);
}

test('mirror：敌方协议面整面替换时附带 priorSkillNames（正名/排除协议同名/排除占位/去重）', () => {
  const branch = sliceBetween(mirror, 'const useProtoSkills', '} else {\n    (pet?.skills');
  assert.match(branch, /priorSkillNames/, '整面替换分支必须产出先验候选技名');
  assert.match(branch, /canonSkillName\(sk\.name\)/, '引擎面技名必须经 canonSkillName 正名');
  assert.match(branch, /protoCanonNames\.has\(nm\)/, '必须排除已在协议面的同名技');
  assert.match(branch, /isPlaceholderSkillName\(nm\)/, '必须排除占位技');
  assert.match(branch, /priorSkillNames\.includes\(nm\)/, '候选技名必须去重');
  assert.match(branch, /\[face·prior\] 敌方协议面附带先验候选/, '必须有 [face·prior] 诊断日志');
  assert.match(branch, /priorFaceLogged\.has\(priorSig\)/, '[face·prior] 必须按签名去重');
  // DTO return：全空时不带字段。
  assert.match(mirror, /\.\.\.\(priorSkillNames\.length > 0 \? \{ priorSkillNames \} : \{\}\)/, '全空时不带字段');
});

test('mirror：[face·prior] 去重 Set 随新局 / 会话两处重置清', () => {
  const resets = mirror.match(/priorFaceLogged\.clear\(\)/g) ?? [];
  assert.equal(resets.length, 2, '必须在新局与会话重置点各清一次');
});

test('OverlayRoot：sideFromJson 透传 priorSkillNames', () => {
  assert.match(overlay, /const priorSkillNames = strArr\(obj\.priorSkillNames\)/);
  assert.match(overlay, /\.\.\.\(priorSkillNames\.length > 0 \? \{ priorSkillNames \}/);
});

test('OverlayRoot 敌方桶排在「常见配装」之后、「配置未知」之前（兜底候选不压前面的来源）', () => {
  const block = sliceBetween(
    overlay,
    'const enemySkills: SkillCell[] = (() => {',
    'if (usageCells.length === 0 && observed.length === 0)',
  );
  const commonIdx = block.indexOf('常见配装（未观测携带）');
  const priorIdx = block.indexOf('s.enemy.priorSkillNames');
  assert.ok(commonIdx >= 0 && priorIdx > commonIdx, 'priorSkillNames 桶必须在常见配装之后');
  assert.ok(
    overlay.indexOf('s.enemy.priorSkillNames') < overlay.indexOf('配置未知（无使用率数据）'),
    'priorSkillNames 桶必须在配置未知兜底之前',
  );
  const bucket = block.slice(commonIdx, priorIdx > commonIdx ? priorIdx : undefined);
  assert.ok(bucket.length > 0);
  const priorSlice = block.slice(Math.max(0, block.indexOf('for (const rawName of s.enemy.priorSkillNames')));
  assert.match(priorSlice, /canonSkillName\(rawName\)/, '逐技 canonSkillName 正名');
  assert.match(priorSlice, /seen\.has\(nm\)/, 'seen 去重');
  assert.match(priorSlice, /isPlaceholderSkillName\(nm\)/, '占位/变形过滤');
  assert.match(priorSlice, /isMorphReplaced\(nm, activeRandomOf\(s\.enemy\)\)/, '变形技过滤');
  assert.match(priorSlice, /usageCells\.push\(bareCell\(nm, 'unknown', 'prior', '使用率先验（推断）'\)\)/);
});


test('ADR-544 D4：priorSkillNames 须过「引擎出战宠 = 协议出战宠」同一只闸（防换人竞态串宠）', () => {
  const branch = sliceBetween(mirror, 'const useProtoSkills', '} else {\n    (pet?.skills');
  const guardIdx = branch.indexOf('engineActiveMatchesProtoActive(');
  const loopIdx = branch.indexOf('for (const sk of pet?.skills ?? []) {');
  assert.ok(guardIdx > 0, '须调用 engineActiveMatchesProtoActive 判据');
  assert.ok(loopIdx > guardIdx, '同一只闸须在引擎技能面 → 先验候选循环之前');
  assert.match(branch, /protoName: resolvedActiveName/, '协议侧取 resolvedActiveName（死宠/未判定为空）');
  assert.match(branch, /getActiveCreatureEntity\(sideKey\)/, '实体锚分叉也要拦');
  assert.match(branch, /if \(priorOwnerSame\) \{[\s\S]{0,300}for \(const sk of pet\?\.skills/, '不同一只不挂先验候选');
});
