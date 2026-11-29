/**
 * 反制推荐 AI 解读事实构造器单测（ADR-092 A 批 · 解说层）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/counter-commentary.test.ts
 *
 * 覆盖：
 * - context.kind 恒为 'advisor_explain'（服务端直答模式：跳意图链/提案链的契约锚点）；
 * - 实证块数值 = 引擎产物原值（伤害/HP/发数逐项出现，构造器零推算——F8）；
 * - 口径戳：live → 实战携带率%+场数；未命中缓存 → 图鉴假设（与推荐卡徽章同口径）；
 * - 任务指令含「只允许引用材料数值」与「不要输出提案」双禁令；
 * - 块数 ≤ 服务端 MAX_CONTEXT_BLOCKS(8)，材料自 contained（不依赖 gap_types）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildCounterCommentary } from '../src/core/counterCommentary.ts';
import type { CounterPickV2Op } from '../src/wasm/teamAdvisor.ts';

/** 引擎出参 fixture（形状对齐 wasm teamAdvisor.CounterPickV2Op） */
function opFixture(): CounterPickV2Op {
  return {
    family_id: 42,
    pet_name: '水泡壳',
    score: 19.0,
    skills: ['天洪', '虹光冲击', '升龙咆哮', '后发制人'],
    direction: 'magical',
    evidence: [
      {
        threat: '迪莫',
        our_skill: '升龙咆哮',
        our_damage: 196,
        their_hp: 374,
        kills_in: 2,
        their_skill: '升龙咆哮',
        their_damage: 129,
        our_hp: 360,
        survives_hits: 2,
      },
      {
        threat: '火神',
        our_skill: '天洪',
        our_damage: 467,
        their_hp: 369,
        kills_in: 1,
        their_skill: '压扁',
        their_damage: 167,
        our_hp: 360,
        survives_hits: 2,
      },
    ],
    reasons: ['对迪莫确2（升龙咆哮 期望196，两发 ≥ HP374）'],
  };
}

test('kind=advisor_explain（直答模式契约：跳意图链与提案链）', () => {
  const { context } = buildCounterCommentary({ op: opFixture() });
  assert.equal(context.kind, 'advisor_explain');
  // 自 contained：不依赖 gap_types（直答模式也不消费它）
  assert.equal(context.gap_types, undefined);
});

test('实证数值 = 引擎原值逐项透传（构造器零推算，F8）', () => {
  const { context } = buildCounterCommentary({ op: opFixture() });
  const fact = context.blocks[0];
  assert.equal(context.blocks.length, 2, '实证块 + 口径边界块');
  assert.match(fact.title, /damage_core/);
  for (const fragment of [
    '水泡壳', '魔攻向', '19.0',
    '天洪、虹光冲击、升龙咆哮、后发制人',
    '对 迪莫', '升龙咆哮 期望伤害 196', '其HP 374', '确2',
    '对方 升龙咆哮 期望伤害 129', '可接 2 发',
    '对 火神', '天洪 期望伤害 467', '确1', '对方 压扁 期望伤害 167',
  ]) {
    assert.ok(fact.body.includes(fragment), `实证块应含「${fragment}」`);
  }
  // 口径边界块显式声明两大盲区（速度/先手、功能技）与 worst-case
  const bounds = context.blocks[1].body;
  assert.match(bounds, /worst-case/);
  assert.match(bounds, /速度与先手权/);
  assert.match(bounds, /功能技/);
});

test('口径戳：live → 自报携带率%+局数（ADR-305 AD-2 口径如实标注）；未命中缓存 → 图鉴假设', () => {
  const op = opFixture();
  const { context } = buildCounterCommentary({
    op,
    threatBuilds: { 迪莫: { source: 'live', share: 0.42, usageCount: 87 } },
  });
  const fact = context.blocks[0].body;
  // ADR-305 AD-2（2026-11-07）：pet-builds 数据源 = 工具用户自报（结算帧无技能面），
  // 原文案「实战主流携带率」为口径错标，已改「工具用户自报主流携带率…（N 局）」。
  assert.match(fact, /对 迪莫[\s\S]*?工具用户自报主流携带率 42%（87 局）/);
  // 火神无缓存 → 图鉴假设兜底（与卡片徽章同口径）
  assert.match(fact, /对 火神[\s\S]*?图鉴最高威力假设/);
});

test('口径戳：wiki → PVP 使用率参考档（ADR-093 中间层）', () => {
  const op = opFixture();
  const { context } = buildCounterCommentary({
    op,
    threatBuilds: {
      迪莫: { source: 'live', share: 0.42, usageCount: 87 },
      火神: { source: 'wiki' },
    },
  });
  const fact = context.blocks[0].body;
  assert.match(fact, /对 火神[\s\S]*?PVP 使用率参考（第三方聚合样本，非实战口径）/);
  // 口径边界块须显式声明参考档的近似性质
  assert.match(context.blocks[1].body, /「参考」口径/);
});

test('任务指令双禁令：只许引用材料数值 + 不出提案代码块', () => {
  const { question } = buildCounterCommentary({ op: opFixture() });
  assert.match(question, /只允许引用材料中出现的数值/);
  assert.match(question, /禁止编造或推算/);
  assert.match(question, /不要输出提案/);
  assert.ok(question.length <= 1000, '不超服务端 MAX_QUESTION_CHARS(1000)');
});
