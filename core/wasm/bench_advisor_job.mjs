// Loy Showdown · ADR-460 P2-0 标定脚本（军师搜索作业：吞吐 / 单节点内存 / 冷启动 / 内存阀行为）
//
// 用途：为「后台 Worker 宿主 + 零预算搜索」标定四组数：
//   ① 冷启动：wasm 编译+实例化（fs 读盘，浏览器 fetch 路径另测）；
//   ② 价值网两岗加载耗时；
//   ③ 吞吐：step(N) 的模拟/秒（Standard 机体 = 启发式 rollout + 价值网两岗）；
//   ④ 单节点内存：阀前段「节点数 ↔ wasm 线性内存字节数」差分（每节点一整份 BattleState 深拷贝）；
//   以及默认阀 TREE_NODE_CAP_DEFAULT=1500（P2-0 标定后，2026-12-08）的实际行为
//   （rebuilds>0 后节点数被压住、根层统计继续涨）。
//
// 运行：node bench_advisor_job.mjs [--worker] [--iters 3000] [--budget-ms 60000] [--out <json>]
//   --worker：用 worker_threads 在独立线程跑（独立 wasm 实例，与生产 Web Worker 同构）；
//            不加则当前线程跑（对照：同实例无线程切换开销）。
//   阶段：opening（开局态）与 midgame（推进 8 回合后的中盘态）各跑一轮——BattleState 的
//   events/log 随对局增长，单节点内存要分阶段看。
//
// 证据去向：结果 JSON 存 docs/verify/evidence/ADR-460-p2-spike/（私有仓路径，公开仓不含该目录；或由 --out 指定），
//   标定结论（TREE_NODE_CAP / 实机目标值）回写 ADR-460 §8.8。

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { isMainThread, Worker, parentPort } from 'node:worker_threads';

const argValue = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const modelDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/models');

// ── 代表性 6v6 队伍（确定性字面量；真实量级的六维 / 4 技 / 能量）──

const SKILL = (name, power, type, category, energyCost = 2, priority = 0) => ({
  name, power, type, category, priority, energy_cost: energyCost,
});
const PET = (name, types, hp, atk, matk, def, mdef, spd, skills, trait) => ({
  name, types, hp, energy: 10, energy_cap: 10,
  attack: atk, magic_attack: matk, defense: def, magic_defense: mdef, speed: spd,
  skills, ...(trait ? { trait_name: trait } : {}),
});

const MY_TEAM = [
  PET('乌拉塔', ['dark', 'ice'], 493, 300, 150, 200, 150, 120, [
    SKILL('暗突袭', 70, 'dark', 'physical'), SKILL('冰锋突刺', 65, 'ice', 'physical'),
    SKILL('夜幕', 0, 'dark', 'status', 0), SKILL('汲取', 50, 'dark', 'special', 3),
  ], '夜行'),
  PET('圣光迪莫', ['light'], 425, 180, 260, 150, 170, 150, [
    SKILL('光焰爆破', 85, 'light', 'special', 3), SKILL('圣光洗礼', 60, 'light', 'special'),
    SKILL('聚能', 0, 'light', 'status', 0), SKILL('光刃', 55, 'light', 'physical'),
  ]),
  PET('岩甲兽', ['ground'], 560, 240, 120, 260, 200, 85, [
    SKILL('岩崩', 75, 'ground', 'physical'), SKILL('大地震荡', 80, 'ground', 'physical', 3),
    SKILL('硬化和坚壁', 0, 'ground', 'status', 0), SKILL('投掷巨岩', 65, 'ground', 'physical'),
  ]),
  PET('疾风隼', ['flying'], 400, 210, 190, 150, 140, 168, [
    SKILL('风刃', 60, 'flying', 'special'), SKILL('俯冲', 75, 'flying', 'physical'),
    SKILL('加速', 0, 'flying', 'status', 0), SKILL('空气斩', 55, 'flying', 'special', 3),
  ]),
  PET('熔火蜥', ['fire'], 470, 160, 290, 160, 180, 110, [
    SKILL('烈焰喷发', 85, 'fire', 'special', 3), SKILL('火花', 45, 'fire', 'special', 1),
    SKILL('引燃', 0, 'fire', 'status', 0), SKILL('火焰漩涡', 60, 'fire', 'special'),
  ], '引燃'),
  PET('碧水灵', ['water'], 510, 170, 250, 190, 210, 105, [
    SKILL('激流炮', 80, 'water', 'special', 3), SKILL('水之护盾', 0, 'water', 'status', 0),
    SKILL('泡沫', 45, 'water', 'special', 1), SKILL('深海汲取', 60, 'water', 'special'),
  ]),
];
const ENEMY_TEAM = [
  PET('雷霆狮', ['electric'], 445, 280, 170, 170, 150, 155, [
    SKILL('雷霆万钧', 80, 'electric', 'physical', 3), SKILL('电光石火', 40, 'electric', 'physical', 1, 1),
    SKILL('充电', 0, 'electric', 'status', 0), SKILL('雷之牙', 60, 'electric', 'physical'),
  ]),
  PET('荆棘妖', ['grass'], 480, 200, 230, 180, 180, 118, [
    SKILL('寄生种子', 0, 'grass', 'status', 0), SKILL('飞叶风暴', 80, 'grass', 'special', 3),
    SKILL('吸取', 50, 'grass', 'special'), SKILL('缠绕', 55, 'grass', 'physical'),
  ], '寄生'),
  PET('冰晶龙', ['ice', 'dragon'], 520, 260, 200, 200, 190, 128, [
    SKILL('极寒冰息', 80, 'ice', 'special', 3), SKILL('龙之爪', 70, 'dragon', 'physical'),
    SKILL('冰甲', 0, 'ice', 'status', 0), SKILL('霜冻', 60, 'ice', 'special'),
  ]),
  PET('暗影猫', ['dark'], 410, 230, 210, 140, 150, 162, [
    SKILL('暗影爪', 65, 'dark', 'physical'), SKILL('诅咒', 0, 'dark', 'status', 0),
    SKILL('暗影球', 70, 'dark', 'special', 3), SKILL('偷袭', 50, 'dark', 'physical', 2, 1),
  ]),
  PET('圣辉天马', ['light', 'flying'], 500, 190, 270, 170, 200, 145, [
    SKILL('圣光冲击', 80, 'light', 'special', 3), SKILL('天翔', 70, 'flying', 'physical'),
    SKILL('祝福', 0, 'light', 'status', 0), SKILL('辉光弹', 55, 'light', 'special'),
  ]),
  PET('赤炎蜥王', ['fire', 'dragon'], 530, 300, 220, 190, 160, 132, [
    SKILL('龙炎吐息', 85, 'fire', 'special', 3), SKILL('烈焰冲锋', 75, 'fire', 'physical'),
    SKILL('蓄势', 0, 'fire', 'status', 0), SKILL('火牙', 60, 'fire', 'physical'),
  ]),
];

const snapJson = JSON.stringify({
  my: { pets: MY_TEAM },
  enemy: { pets: ENEMY_TEAM },
  my_current_idx: 0,
  enemy_current_idx: 0,
  home_side_idx: 0,
  rng_seed: 460,
});
const stepAction = (idx) => JSON.stringify({ type: 'use_skill', skill_index: idx, use_resonance: false });

// ── 标定主体 ──

async function runBench() {
  const itersTarget = Number(argValue('iters', 3000));
  const budgetMs = Number(argValue('budget-ms', 60000));

  const result = { schema: 'adr460-p2-spike/1', node: process.version, worker: !isMainThread, phases: [] };

  // ① 冷启动（fs 读盘 + 编译 + 实例化；浏览器 fetch 路径的冷启动在候选车上另测）
  let t = performance.now();
  const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
  const wasmBytes = readFileSync(path.join(wasmDir, 'battle-core_bg.wasm'));
  // 注意：initSync 返回的是**裸 wasm 导出**（原始 ABI：指针 + 长度），带字符串/切片参数的
  // 函数必须走 glue 上的包装（verify_*.mjs 同款）；裸导出只拿来读线性内存字节数。
  const rawExports = glue.initSync({ module: wasmBytes });
  result.cold_start_ms = Math.round(performance.now() - t);
  result.wasm_bytes = wasmBytes.length;
  const memBytes = () => rawExports.memory.buffer.byteLength;

  // ② 价值网两岗加载
  result.net_load_ms = {};
  for (const [key, file, loader] of [
    ['cell', 'value_net_v2_3008_observed_cell.onnx', 'advisor_cell_net_load_bytes'],
    ['leaf', 'value_net_v2_3008_observed.onnx', 'advisor_leaf_net_load_bytes'],
  ]) {
    t = performance.now();
    const bytes = new Uint8Array(readFileSync(path.join(modelDir, file)));
    const ok = glue[loader](bytes);
    if (!ok) throw new Error(`${loader} 加载失败：${file}`);
    result.net_load_ms[key] = { ms: Math.round(performance.now() - t), bytes: bytes.length };
  }

  const runPhase = (name, prepSteps) => {
    t = performance.now();
    glue.battle_start(snapJson, 'Standard');
    const startMs = Math.round(performance.now() - t);
    let turn = 1;
    for (let i = 0; i < prepSteps; i += 1) {
      const out = JSON.parse(glue.battle_step_both(stepAction(i % 2), stepAction((i + 1) % 2)));
      turn = out.turn ?? turn;
      if (out.finished) break;
    }
    const phase = { name, battle_start_ms: startMs, turn, samples: [] };

    t = performance.now();
    const started = JSON.parse(glue.advisor_job_start());
    const jobId = started.job_id;
    phase.job_open_ms = Math.round(performance.now() - t);
    phase.mem_before_bytes = memBytes();

    // 首个可见建议的前提：根层铺满 = step(1)
    t = performance.now();
    glue.advisor_job_step(jobId, 1);
    phase.first_step_ms = +(performance.now() - t).toFixed(1);

    const phaseT0 = performance.now();
    let totalIters = 0;
    let toSufficientMs = null;
    while (true) {
      const stepT = performance.now();
      const raw = glue.advisor_job_step(jobId, 200);
      const stepMs = performance.now() - stepT;
      const p = JSON.parse(raw);
      totalIters = p.iterations;
      phase.samples.push({
        iters: p.iterations, my_sims: p.my_simulations, my_visits: p.my_root_visits,
        enemy_sims: p.enemy_simulations, my_nodes: p.my_node_count, enemy_nodes: p.enemy_node_count,
        rebuilds: p.rebuilds, mem: memBytes(), step_ms: +stepMs.toFixed(1),
      });
      if (toSufficientMs === null && p.my_root_visits >= 200) {
        toSufficientMs = +(performance.now() - phaseT0).toFixed(0);
      }
      const elapsed = performance.now() - phaseT0;
      if (totalIters >= itersTarget || elapsed >= budgetMs) {
        phase.wall_ms = Math.round(elapsed);
        break;
      }
    }
    phase.to_my_visits_200_ms = toSufficientMs;

    t = performance.now();
    const assembled = glue.advisor_job_assemble(jobId);
    phase.assemble_ms = +(performance.now() - t).toFixed(1);
    phase.assemble_bytes = assembled ? assembled.length : 0;

    const last = phase.samples.at(-1);
    phase.final = {
      iters: last.iters, my_sims: last.my_sims, enemy_sims: last.enemy_sims,
      my_nodes: last.my_nodes, enemy_nodes: last.enemy_nodes, rebuilds: last.rebuilds,
      sims_per_sec: +(1000 * (last.my_sims + last.enemy_sims) / phase.wall_ms).toFixed(1),
    };
    // 单节点字节：阀前段（rebuilds 恒 0）首尾差分；线性内存按 64KB 页增长，段内节点数要足够多。
    // 口径注意：只有「干净分配器段」（页还在增长、无复用）可信——分配器释放的页会复用，
    // 页复用段的 mem 差分偏小 ⇒ bytes_per_node 被低估（P2-0 标定中 midgame 段比 opening 低约
    // 4 倍即此效应，标定以 opening 段的 ≈90-100KB/节点为准，见私有仓 docs/verify/evidence/ADR-460-p2-spike/）。
    const preValve = phase.samples.filter((s) => s.rebuilds === 0 && s.iters > 0);
    if (preValve.length >= 2) {
      const a = preValve[0];
      const b = preValve[preValve.length - 1];
      const dNodes = (b.my_nodes + b.enemy_nodes) - (a.my_nodes + a.enemy_nodes);
      if (dNodes > 100) {
        phase.bytes_per_node = +((b.mem - a.mem) / dNodes).toFixed(0);
      }
    }
    glue.advisor_job_drop(jobId);
    glue.battle_end();
    return phase;
  };

  result.phases.push(runPhase('opening', 0));
  result.phases.push(runPhase('midgame', 8));
  result.generated_at = new Date().toISOString();
  return result;
}

if (isMainThread && process.argv.includes('--worker')) {
  const worker = new Worker(fileURLToPath(import.meta.url), { argv: process.argv.slice(2) });
  worker.on('message', (result) => {
    const out = argValue('out');
    if (out) writeFileSync(path.resolve(out), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    process.exit(0);
  });
  worker.on('error', (err) => { console.error('worker error:', err); process.exit(1); });
} else {
  runBench()
    .then((result) => {
      if (!isMainThread) parentPort.postMessage(result);
      else {
        const out = argValue('out');
        if (out) writeFileSync(path.resolve(out), JSON.stringify(result, null, 2));
        console.log(JSON.stringify(result));
      }
    })
    .catch((err) => { console.error(err); process.exit(1); });
}
