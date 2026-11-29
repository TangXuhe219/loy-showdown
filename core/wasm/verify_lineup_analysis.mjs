// Loy Showdown · 配队分析 WASM 冒烟（ADR-368 批 1 · Node）
//
// 加载 wasm-bindgen 产物（damage-core.js），调用 lineup_analyze / lineup_evaluate_patch。
// 运行：node core/wasm/verify_lineup_analysis.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const wasmDir = path.resolve(root, 'desktop/web/packages/web-app/public/wasm');

const glue = await import(pathToFileURL(path.join(wasmDir, 'damage-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'damage-core_bg.wasm'));
glue.initSync({ module: bytes });

if (typeof glue.lineup_analyze !== 'function') {
  console.error('FAIL: lineup_analyze 导出不存在');
  process.exit(1);
}
if (typeof glue.lineup_evaluate_patch !== 'function') {
  console.error('FAIL: lineup_evaluate_patch 导出不存在');
  process.exit(1);
}

const forms = JSON.parse(readFileSync(path.resolve(root, 'core/lineup-analysis/data/form_base_stats.json'), 'utf-8')).forms;
const skillTable = JSON.parse(readFileSync(path.resolve(root, 'core/lineup-analysis/data/skill_tags.json'), 'utf-8')).by_uid;

const [formUid, form] = Object.entries(forms).find(([, f]) => f.base_stats.speed > 0);
const attackSkills = Object.entries(skillTable)
  .filter(([, s]) => (s.category === 'physical' || s.category === 'magical') && s.power > 0)
  .slice(0, 4)
  .map(([uid, s]) => ({
    uid,
    name: s.name,
    type_name: s.type_name,
    category: s.category,
    power: s.power,
    cost: s.cost,
    priority: s.priority,
    hits: s.hits,
    learn_method: 'level_up',
  }));

const input = {
  version: 1,
  source: 'own_team',
  config: { level: 60, max_per_category: 3, include_pet_swap: false, include_opponent_plan: false },
  team: [{
    slot: 0,
    form_uid: formUid,
    pet_name: form.pet_name,
    types: form.types,
    base_stats: form.base_stats,
    level: 60,
    nature: { name: '固执' },
    ivs: { speed: 10, attack: 10 },
    bloodline: { kind: 'none' },
    trait_name: null,
    skills: attackSkills,
    learnable_skills: attackSkills,
    available_bloodlines: [],
    provenance: { nature: 'user_config', ivs: 'user_config', bloodline: 'user_config', skills: 'user_config' },
  }],
  opponent: [],
  threats: [],
  candidates: [],
};

const t0 = Date.now();
const analysis = glue.lineup_analyze(input);
const elapsed = Date.now() - t0;

console.log('analysis:', JSON.stringify({
  degraded: analysis.degraded,
  id: analysis.analysis_id,
  archetype: analysis.summary?.archetype?.primary?.key,
  median: analysis.profile?.speed_band?.median,
  opts: analysis.optimizations?.length,
  dq: analysis.data_quality?.approximations?.length,
}, null, 1));
console.log(`耗时: ${elapsed}ms`);

const ok =
  analysis &&
  analysis.degraded === false &&
  typeof analysis.analysis_id === 'string' &&
  analysis.analysis_id.startsWith('sha256:') &&
  analysis.profile?.speed_band?.median > 0 &&
  analysis.pets?.length === 1;
if (!ok) {
  console.error('FAIL: 分析输出不符合契约');
  process.exit(1);
}

// 2026-11-20 实机缺陷回归：patch 必须是 plain object，不能是 JS Map，
// 否则前端 patch.slot === undefined ⇒「槽位 NaN 不在分析输入中」。
const firstOpt = analysis.optimizations?.[0];
if (firstOpt) {
  const slot = firstOpt.patch?.slot;
  console.log('patch slot type:', typeof slot, 'value:', slot);
  if (typeof slot !== 'number' || !Number.isInteger(slot)) {
    console.error('FAIL: patch.slot 不是 plain object 数值（Map 序列化回归）');
    process.exit(1);
  }
}

const evalResult = glue.lineup_evaluate_patch(input, {
  kind: 'set_nature',
  slot: 0,
  nature_name: '胆小',
});
console.log('patch eval:', JSON.stringify(evalResult, null, 1));
if (!evalResult || evalResult.accepted !== true) {
  console.error('FAIL: set_nature patch 应被引擎接受');
  process.exit(1);
}

console.log('PASS: lineup_analyze + lineup_evaluate_patch');
