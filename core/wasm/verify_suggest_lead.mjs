// Loy Showdown · suggest_lead 端到端冒烟（ADR-068 β③ · Node）
//
// 加载 wasm-bindgen 产物（battle-core.js），调用 suggest_lead 导出，
// 已知质变对（覆盖队02 vs 覆盖队05，离线报告：lead_slot=4，Δ=+1.0）应复现。
//
// 运行：node core/wasm/verify_suggest_lead.mjs（仓库根或 core/wasm 均可）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const wasmDir = path.resolve(root, 'desktop/web/packages/web-app/public/wasm');

const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'battle-core_bg.wasm'));
glue.initSync({ module: bytes });

if (typeof glue.suggest_lead !== 'function') {
  console.error('FAIL: suggest_lead 导出不存在');
  process.exit(1);
}

const pool = JSON.parse(readFileSync(
  path.resolve(root, 'tools/ml/training_data/review/lineups_v1.json'), 'utf-8',
));
const toEntry = (t) => ({ source: t.source, pets: t.pets, label: t.label });

// 已知质变对：覆盖队02(idx1) vs 覆盖队05(idx4)——离线报告 lead_slot=4、slot 0% → best 100%
const myTeam = toEntry(pool[1]);
const enemyTeam = toEntry(pool[4]);

const t0 = Date.now();
const suggestion = glue.suggest_lead(myTeam, enemyTeam);
const elapsed = Date.now() - t0;

console.log('LeadSuggestion:', JSON.stringify(suggestion, null, 1));
console.log(`耗时: ${elapsed}ms（含首局 JIT）`);

const ok =
  suggestion &&
  Array.isArray(suggestion.best_order) &&
  suggestion.best_order.length === 6 &&
  suggestion.best_order[0] === 4 &&
  suggestion.delta > 0.9;

if (!ok) {
  console.error(`FAIL: 与离线报告不符（期望 lead_slot=4 且 Δ>0.9）`);
  process.exit(1);
}
console.log(`PASS: lead_slot=4 复现离线质变（Δ=${suggestion.delta}）`);
