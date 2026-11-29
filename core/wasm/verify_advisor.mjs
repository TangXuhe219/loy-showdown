// Loy Showdown · AI 军师（敌方预测/博弈倾向/止损换人）WASM 冒烟验证脚本（Node）
//
// 用途：加载 wasm-bindgen web target 产物：
//   ① battle_start → 多次 battle_step（每回合 AI 动作被 M4 敌手模型记录）→ 验证
//      battle_enemy_model_summary（博弈倾向）与 battle_enemy_prediction_summary（敌方预测）。
//   ② 构造「敌方一击可杀当前精灵 + 存在安全后备」场景 → 验证 search_best_action_on_session
//      （0-4 浮窗/桌面路径同源入口，P1-15 会话态搜索）返回止损换人动作。
//
// 运行：node verify_advisor.mjs（需在 core/wasm 目录下，产物在 web-app public/wasm/）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');

const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'battle-core_bg.wasm'));
glue.initSync({ module: bytes });

// 双方同属性（normal）高血量低伤 → 保证对局进行数回合仍活跃（敌方预测需在非终局查询）
const snap = {
  my: {
    pets: [
      {
        name: '岩甲兽',
        types: ['normal'],
        hp: 700,
        energy: 10,
        energy_cap: 10,
        attack: 120,
        magic_attack: 120,
        defense: 120,
        magic_defense: 120,
        speed: 100,
        skills: [
          { name: '撞击', power: 40, type: 'normal', category: 'physical', priority: 0, energy_cost: 2 },
          { name: '蓄力', power: 0, type: 'normal', category: 'status', priority: 0, energy_cost: 0 },
        ],
      },
    ],
  },
  enemy: {
    pets: [
      {
        name: '铁壳龟',
        types: ['normal'],
        hp: 700,
        energy: 10,
        energy_cap: 10,
        attack: 120,
        magic_attack: 120,
        defense: 120,
        magic_defense: 120,
        speed: 95,
        skills: [
          { name: '猛撞', power: 45, type: 'normal', category: 'physical', priority: 0, energy_cost: 2 },
          { name: '蓄力', power: 0, type: 'normal', category: 'status', priority: 0, energy_cost: 0 },
        ],
      },
    ],
  },
};
const snapJson = JSON.stringify(snap);

const assert = (cond, msg) => {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); }
  console.log(`PASS: ${msg}`);
};

const actionJson = JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false });

// 1. 开局
const init = JSON.parse(glue.battle_start(snapJson, 'Free'));
console.log('=== battle_start === turn:', init.turn, 'finished:', init.finished);

// 2. 未观测 → 博弈倾向应为空串（battleCore 包装层再降级为 null）
const emptySummary = glue.battle_enemy_model_summary();
console.log('未观测时 enemy_model_summary:', JSON.stringify(emptySummary));
assert(emptySummary === '', '首回合前无敌方观测 → 倾向汇总空串');

// 3. 打至多 3 回合（玩家手动 use_skill；AI 由引擎 MCTS 决策并被 M4 记录）
let finished = false;
let pending = false;
for (let i = 0; i < 3 && !finished && !pending; i++) {
  const out = JSON.parse(glue.battle_step(actionJson));
  finished = out.finished === true;
  pending = out.pending != null && out.pending.type !== undefined;
  console.log(`回合 ${i + 1}: turn=${out.turn} finished=${finished} pending=${pending ? out.pending.type : '-'}`);
}

// 4. 博弈倾向：≥1 个完整回合 → 有观测 → 结构化 JSON（真实贝叶斯后验）
const summaryRaw = glue.battle_enemy_model_summary();
console.log('enemy_model_summary:', summaryRaw);
assert(summaryRaw !== '', '≥1 回合结算后倾向汇总非空');
const summary = JSON.parse(summaryRaw);
assert(summary.observed_turns >= 1, `observed_turns>=1（实际 ${summary.observed_turns}）`);
assert(summary.history.length === summary.observed_turns, 'history 长度与观测数一致');
const t = summary.tendency;
assert(!!t.primary_style && !!t.primary_style_label, '主风格 key+label 存在');
assert(typeof t.primary_probability === 'number' && t.primary_probability > 0, '主风格概率>0');
assert(['low', 'medium', 'high'].includes(t.confidence), `置信 key 合法（实际 ${t.confidence}）`);
assert(typeof t.suggestion === 'string' && t.suggestion.length > 0, '应对建议非空');

// 5. 敌方预测：非终局/非暂停时 → Top-3 结构（含威胁/置信）
const predRaw = glue.battle_enemy_prediction_summary('Free');
console.log('enemy_prediction_summary:', predRaw);
if (predRaw !== '') {
  const pred = JSON.parse(predRaw);
  assert(Array.isArray(pred.predictions) && pred.predictions.length > 0, 'predictions 数组非空');
  for (const p of pred.predictions) {
    assert(typeof p.name === 'string' && p.name.length > 0, `预测动作名存在（${p.name}）`);
    assert(typeof p.probability === 'number' && p.probability > 0, `概率>0（${p.name}）`);
    assert(['low', 'medium', 'high'].includes(p.threat_level), `威胁等级合法（${p.threat_level}）`);
  }
  assert(typeof pred.confidence === 'number' && pred.confidence >= 0, `置信度>=0（${pred.confidence}）`);
} else {
  console.log('（预测不可用：对局已终局/暂停 —— paused_awaiting_input 语义，属预期）');
}

// 6. 止损换人：search_best_action_on_session（浮窗/桌面路径同源入口，P1-15 会话态搜索）
//
//    构造「敌方一击可杀当前精灵 + 存在安全后备」的会话态，断言返回 switch_pet。
//    伤害走 calculate_skill_damage 的「零属性 → maxHp 比值」兜底分支
//    （battle_engine：round(power × 攻方 maxHp / 守方 maxHp)），故快照刻意不下发六项属性
//    （缺省 0 触发兜底），使场景确定可复现：
//      敌方 → 我方当前：round(100×150/100)=150 ≥ 100（可杀当前）
//      敌方 → 我方后备：round(100×150/300)=50  < 300（后备安全）
//      我方 → 敌方：    round(30×100/150)=20   < 150（非击杀 → 不抢「击杀优先」，落到紧急换人）
const stopLossSnap = {
  my: {
    pets: [
      { name: '我方当前', hp: 100, skills: [{ name: '撞击', power: 30, type: 'normal', category: 'physical', priority: 0, energy_cost: 0 }] },
      { name: '我方后备', hp: 300, skills: [{ name: '撞击', power: 30, type: 'normal', category: 'physical', priority: 0, energy_cost: 0 }] },
    ],
  },
  enemy: {
    pets: [
      { name: '敌方重炮', hp: 150, skills: [{ name: '重击', power: 100, type: 'normal', category: 'physical', priority: 0, energy_cost: 0 }] },
    ],
  },
};
glue.battle_start(JSON.stringify(stopLossSnap), 'Free');
const emergencyRaw = glue.search_best_action_on_session(0, 'Free');
console.log('search_best_action_on_session（止损场景）:', emergencyRaw);
assert(emergencyRaw != null, '有活动会话时止损搜索应返回动作（非 undefined）');
const emergency = JSON.parse(emergencyRaw);
assert(emergency.type === 'switch_pet', `止损场景应建议换人（实际 ${emergency.type}）`);
assert(emergency.pet_index === 1, `应换入安全后备 pet_index=1（实际 ${emergency.pet_index}）`);

// ── 步骤 7（M2 2-2 · ADR-044 D1）：session_advice 五区块导出（与 FFI 同名同义）──
// 同一止损会话直接调用：断言五区块键齐 + my_recommendation 结构完整
// （语义断言归 battle-ai 单测；此处只验证导出契约形状，Windows 浮窗④消费面同源）。
const adviceRaw = glue.session_advice();
console.log('session_advice（五区块）:', adviceRaw ? `${adviceRaw.slice(0, 100)}…` : adviceRaw);
assert(adviceRaw != null, '有活动会话时 session_advice 应返回五区块 JSON');
const advice = JSON.parse(adviceRaw);
for (const key of ['turn', 'situation_summary', 'risk_alert', 'my_recommendation', 'enemy_prediction', 'tendency']) {
  assert(key in advice, `五区块缺键 ${key}`);
}
assert(
  typeof advice.my_recommendation.best_action === 'string' && advice.my_recommendation.best_action.length > 0,
  'my_recommendation.best_action 应为非空展示名',
);
assert(typeof advice.my_recommendation.win_rate === 'number', 'my_recommendation.win_rate 应为数值');

glue.battle_end();
console.log('\n✅ AI 军师（敌方预测/博弈倾向/止损换人/五区块）WASM 冒烟验证通过');
