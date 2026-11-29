/**
 * 阵容码备注解析 / DJB2 哈希 / 上报去重键单测（2026-09-21，映射修复上报 Web 接线批次）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/lineup-code-repair.test.ts
 *
 * 背景：Web 阵容码导入此前的静默修复只消费服务端 mapping_patch，未知/错误映射从不上报
 * （管理端「映射修复上报」页因此无数据）。本批对齐 Android MappingDetector 补齐
 * 「按名兜底静默修复 + 上报」链路，本文件覆盖其纯逻辑前置：
 *
 * - hashLineupCode：DJB2 32 位无符号 hex（对齐 Android LineupCode.kt:285 语义，
 *   参考值由 Python 独立实现按 Kotlin Int 溢出语义计算）。
 * - parsePetCommentEntries / parseSkillNamesFromComment / parsePetNamesFromComment：
 *   游戏复制文本的备注行解析（同名多形态**不去重**按位对齐，CORR-RECOG-003 场景）。
 * - mappingReportDedupKey：会话内上报去重键（对齐 Android UnknownMappingReport.dedupKey）。
 *
 * ADR-064 D3 改造：协议实现已收敛到 Rust crate，本测试经 WASM 门面（异步）消费——
 * 断言**固定期望值**（不在测试内保留 TS 参考实现，避免重新引入分叉）。
 */
import './wasm-node-support.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  hashLineupCode,
  parsePetCommentEntries,
  parsePetNamesFromComment,
  parseSkillNamesFromComment,
} from '../src/core/lineupCodeCore.ts';
import { mappingReportDedupKey, type UnknownMappingReport } from '../src/api/mappingReport.ts';

// ── hashLineupCode：与 Kotlin Int 溢出语义对齐 ──

test('hashLineupCode：Python 参考值（Kotlin Int 溢出语义）逐一对齐', async () => {
  // 参考值由 Python 按「(h*33+cp) 环绕到 Int32 → and 0x7FFFFFFF」独立计算
  assert.equal(await hashLineupCode('AB'), '005972e8');
  assert.equal(await hashLineupCode('B~G6X~~~Q~C'), '1407a186');
  assert.equal(await hashLineupCode('洛奕'), '0067d415');
  assert.equal(await hashLineupCode('### 测试队伍'), '61263cda');
  assert.equal(await hashLineupCode('empty'), '0f605c34');
});

test('hashLineupCode：固定向量（含增补平面字符按码点迭代）', async () => {
  // 值由 Python 独立实现（同 Kotlin Int 语义）计算后固化——测试内不保留第二份协议实现
  const vectors: Array<[string, string]> = [
    ['### 测试队伍', '61263cda'],
    ['# 卡瓦重：地系血脉、{猛撞、守护}', '31d18589'],
    ['B~G6X~~~Q~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~', '56dfdf44'],
    ['emoji 🐉↔增补平面 + 中文混排', '6902e9d6'],
  ];
  for (const [input, expected] of vectors) {
    assert.equal(await hashLineupCode(input), expected, `样本 ${input.slice(0, 16)}…`);
  }
});

test('hashLineupCode：空白输入返回 empty 哨兵', async () => {
  assert.equal(await hashLineupCode(''), 'empty');
  assert.equal(await hashLineupCode('   \n\t '), 'empty');
});

// ── 备注解析 ──

test('parsePetCommentEntries：游戏复制文本多行格式逐行解析', async () => {
  const full = [
    '### 雨林先锋',
    '',
    '# 卡瓦重：地系血脉、{猛撞、守护、祝福、冰冻光束}',
    'B~G6X~~~Q~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~',
    '',
    '# 岚鸟：本来的样子、{暴风、休息}',
    '使用说明：粘贴到游戏内导入。',
    'B~G6X~~~Q~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~A~C~',
  ].join('\n');
  const entries = await parsePetCommentEntries(full);
  assert.deepEqual(
    entries.map((e) => [e.petName, e.skillNames]),
    [
      ['卡瓦重', ['猛撞', '守护', '祝福', '冰冻光束']],
      ['岚鸟', ['暴风', '休息']],
    ],
  );
});

test('parsePetCommentEntries：同名多形态不去重、按出场顺序保留（CORR-RECOG-003）', async () => {
  const full = [
    '# 化蝶：平常的样子、{鳞粉、蝶舞}',
    '# 化蝶：平常的样子、{虫鸣、守住}',
    '# 化蝶：平常的样子、{催眠粉、蝶舞}',
    '# 化蝶：平常的样子、{鳞粉、虫鸣}',
  ].join('\n');
  const entries = await parsePetCommentEntries(full);
  assert.equal(entries.length, 4);
  assert.ok(entries.every((e) => e.petName === '化蝶'));
  assert.deepEqual(entries.map((e) => e.skillNames[0]), ['鳞粉', '虫鸣', '催眠粉', '鳞粉']);
});

test('parsePetCommentEntries：半角冒号与单行多 # 片段兼容', async () => {
  assert.deepEqual(await parsePetCommentEntries('#卡瓦重: {猛撞}'), [{ petName: '卡瓦重', skillNames: ['猛撞'] }]);
  const single = '前缀说明 # 卡瓦重：{猛撞、守护} 尾注 # 岚鸟：{暴风}';
  const entries = await parsePetCommentEntries(single);
  assert.deepEqual(
    entries.map((e) => e.petName),
    ['卡瓦重', '岚鸟'],
  );
});

test('parsePetCommentEntries：无 {} 备注行被忽略（说明文字不误入）', async () => {
  assert.deepEqual(await parsePetCommentEntries('### 队伍名\n使用说明：粘贴导入。'), []);
});

test('parseSkillNamesFromComment / parsePetNamesFromComment：Map 按名索引 + 名单去重', async () => {
  const full = ['# 甲：{a、b}', '# 乙：{c}', '# 甲：{d}'].join('\n');
  const byPet = await parseSkillNamesFromComment(full);
  assert.deepEqual(byPet.get('甲'), ['d']);
  assert.deepEqual(byPet.get('乙'), ['c']);
  assert.deepEqual(await parsePetNamesFromComment(full), ['甲', '乙']);
});

// ── 上报去重键 ──

test('mappingReportDedupKey：type:gameId:name:mappedName，空名折叠为空串', () => {
  const base: UnknownMappingReport = { type: 'skill', gameId: 12345 };
  assert.equal(mappingReportDedupKey(base), 'skill:12345::');
  assert.equal(
    mappingReportDedupKey({ ...base, skillName: '猛撞', mappedSkillName: '冲撞' }),
    'skill:12345:猛撞:冲撞',
  );
  assert.equal(
    mappingReportDedupKey({ type: 'pet', gameId: 777, petName: '卡瓦重' }),
    'pet:777:卡瓦重:',
  );
  // skill 类取 skillName、pet 类取 petName（对齐 Android dedupKey 分支）
  assert.equal(
    mappingReportDedupKey({ type: 'skill', gameId: 1, petName: '不应取' }),
    'skill:1::',
  );
});
