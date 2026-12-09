/**
 * ADR-115 技能公式分校准 Web 侧单测（数据层部分）：
 * - `petDimensionScores.getSkillScoresVersion`——seen_version 契约：
 *   skill_scores.json 产物 generated_at_unix（自发反馈入口 SkillFeedbackSpontaneousDialog 消费）。
 * - `petDimensionScores.getSkillFormulaMeta`——ADR-462 D7：产物 formula_version +
 *   formula_meta（离线回退显示源；在线以服务端 summary 下发为准）。
 *
 * 2026-11-26：每日合并窗口曾收口为「每日只评特性」；ADR-462 D3（2026-12-10）恢复
 * 1 特性 + 2 技能，队列阶段机重建于 utils/dailyQuizQueue（断言见 skill-composite-help.test）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// petDimensionScores 模块级缓存（loadSkillScores 幂等）——首个 import 前 mock fetch，
// 注入带 generated_at_unix 头的最小产物（lineup-code-export-format.test 同款 mock 形态）。
const SKILL_SCORES_FIXTURE = {
  generated_at_unix: 1760000000,
  formula_version: 1,
  formula_meta: {
    name: 'adr111_skill_utility_percentile',
    version: 1,
    summary: '技能效用百分位',
    constants: { mod_swift: 1.08 },
  },
  skills: [
    { id: 7999148, name: '振翅', category: 'physical', score: 62, utility: 41.2 },
    { id: 7000090, name: '撞击', category: 'physical', score: 12, utility: 5.1 },
  ],
};
globalThis.fetch = (async (url: string | URL) => ({
  ok: true,
  json: async () => (String(url).includes('skill_scores.json') ? SKILL_SCORES_FIXTURE : { skills: [] }),
})) as unknown as typeof fetch;

const { getSkillScoresVersion, getSkillFormulaMeta, loadSkillScores } = await import(
  '../src/data/petDimensionScores'
);

test('getSkillScoresVersion：loadSkillScores 后透出产物 generated_at_unix（版本锚定源）', async () => {
  const before = getSkillScoresVersion();
  const map = await loadSkillScores();
  assert.ok(map.size > 0, 'skill_scores.json 应有全量技能行');
  const after = getSkillScoresVersion();
  // 首次加载后必有版本；重复加载不变（模块级缓存）
  if (before == null) {
    assert.match(after ?? '', /^\d+$/, '版本应为 generated_at_unix 数字串');
  } else {
    assert.equal(after, before);
  }
});

test('getSkillFormulaMeta：透出产物 formula_meta（formula_version 兜底进 version）', async () => {
  const meta = getSkillFormulaMeta();
  assert.ok(meta, 'fixture 带 formula_meta → 应透出');
  assert.equal(meta!.name, 'adr111_skill_utility_percentile');
  assert.equal(meta!.version, 1);
  assert.equal(meta!.constants?.mod_swift, 1.08);
});
