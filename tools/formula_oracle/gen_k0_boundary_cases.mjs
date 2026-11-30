#!/usr/bin/env node
// 伤害公式「边界靶场」生成器：直接执行 k0-damage.js（游戏客户端公式逐字抄本），
// 产出针对**两个争议点**的定向用例（零伤害边界 / 连击逐段 / 属性与威力下限）。
//
// 复现：
//   node tools/formula_oracle/gen_k0_boundary_cases.mjs \
//     --k0 "temp_references/同行项目/电工/洛克PVP助手/洛克PVP助手/app/hud-compute/kernel/k0-damage.js" \
//     --out docs/collab/damage_dataset_20261130/_gen/boundary_input.jsonl
//
// 输出：一行一案（扁平），`k0` = JS 原件实数（期望值，非 Rust 移植推算）。
// 每案带 `tag`（分类）与 `intent`（这案在证明什么），便于逐桶复核。

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    out[key.slice(2)] = argv[i + 1];
    i += 1;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.k0 || !args.out) {
  console.error("用法: node gen_k0_boundary_cases.mjs --k0 <k0-damage.js> --out <out.jsonl>");
  process.exit(2);
}
const k0Path = path.resolve(args.k0);
const outPath = path.resolve(args.out);
const sourceBytes = fs.readFileSync(k0Path);
const sourceSha256 = crypto.createHash("sha256").update(sourceBytes).digest("hex");
const k0 = require(k0Path);
if (!k0 || typeof k0.damage !== "function") {
  console.error("k0 模块未导出 damage()，拒绝生成");
  process.exit(2);
}

function defaults(overrides = {}) {
  return {
    attack: 380,
    defense: 300,
    power: 120,
    effectiveness: 1,
    stab: true,
    level: 60,
    flat_power_bonus: 0,
    effective_power_percent: 0,
    power_percent: 0,
    attack_modifier_percent: 0,
    defense_modifier_percent: 0,
    hit_count: 1,
    extra_damage: 0,
    uses: 1,
    display_misc_multiplier: 1,
    attacker_independent_multiplier: 1,
    defender_independent_multiplier: 1,
    damage_multiplier_percents: [],
    ...overrides,
  };
}

const cases = [];
function add(tag, intent, input) {
  cases.push({ id: `B${String(cases.length + 1).padStart(3, "0")}`, tag, intent, ...input });
}

// ── 1. 零伤害可达路径（「伤害为 0」到底怎么来的）──
add("zero_damage", "克制倍率为 0（属性免疫）：k0 乘区含 0 ⇒ 伤害必 0", defaults({ effectiveness: 0 }));
add(
  "zero_damage",
  "克制倍率 0 + 6 段：每段都 0，合计 0（不是「最低 1」）",
  defaults({ effectiveness: 0, hit_count: 6 }),
);
add("zero_damage", "显示层乘区置 0 ⇒ 伤害 0", defaults({ display_misc_multiplier: 0 }));
add("zero_damage", "守方独立减伤乘区置 0（100% 减伤）⇒ 伤害 0", defaults({ defender_independent_multiplier: 0 }));
add(
  "zero_damage",
  "大伤害 + 100% 减伤（罗隐/黑暗吞噬形态）：1500 攻 200 威力 仍为 0，不存在「至少剩一点」",
  defaults({ attack: 1500, defense: 300, power: 200, defender_independent_multiplier: 0 }),
);
add(
  "zero_damage",
  "damageMultiplierPercents=-100 ⇒ 该乘区 0 ⇒ 伤害 0",
  defaults({ damage_multiplier_percents: [-100] }),
);
add(
  "zero_damage",
  "damageMultiplierPercents=-120 ⇒ max(0,1+p/100)=0 ⇒ 伤害 0（负超过 100 同样归零，不反弹）",
  defaults({ damage_multiplier_percents: [-120] }),
);
add(
  "zero_damage",
  "两个 -50 乘区（-50 再 -50）= 0.25，不是 0 —— 负百分比是逐乘区 (1+p/100)，不是相加",
  defaults({ damage_multiplier_percents: [-50, -50] }),
);
add(
  "zero_damage",
  "攻方属性 0：k0 先把攻方值 clamp 到 ≥1（不除零），本组合仍被 floor 成 0",
  defaults({ attack: 0, defense: 300 }),
);
add(
  "zero_damage",
  "守方属性 0：k0 把守方值 clamp 到 ≥1，伤害不因除零爆炸",
  defaults({ defense: 0 }),
);
add(
  "zero_damage",
  "威力 0 且无固定加成：k0 把威力 clamp 到 1，极小但非 0（是否被 floor 成 0 看其余乘区）",
  defaults({ power: 0, effectiveness: 1 }),
);
add(
  "zero_damage",
  "威力 20 + flatPowerBonus -50：k0 把 (威力+固定) clamp 到 1（不返回 0）",
  defaults({ power: 20, flat_power_bonus: -50 }),
);

// ── 2. 减伤 / 威力下降的边界（负百分比语义）──
//
// k0 的真实语义（`qkDamagePercentSteps` + `qkPercentFactorF32`）：
// - **effectivePowerPercent < 0** 不进威力（h = max(0,y) ⇒ f = z），而是被塞进
//   **伤害乘区** `(1 + p/100)`（线性、0 下限）⇒ -100 及以下时伤害**归零**；
// - **effectivePowerPercent > 0** 走威力乘区 `(1 + p/100)`，并 floor 有效威力；
// - **attack/defense 百分比** 才走倒数 `1/(1+|p|/100)`（负值永远 >0，不会归零）。
for (const pct of [-20, -30, -50, -80, -99, -100, -150]) {
  add(
    "reduction_boundary",
    `effectivePowerPercent=${pct}：负值不进威力，进伤害乘区 (1+p/100)；-100 起归零`,
    defaults({ power: 120, effective_power_percent: pct }),
  );
}
for (const pct of [-20, -50, -80, -99, -100]) {
  add(
    "reduction_boundary",
    `damageMultiplierPercents=[${pct}]：与 effectivePowerPercent 负值同一条乘区，-100 起归零`,
    defaults({ damage_multiplier_percents: [pct] }),
  );
}
for (const m of [0.5, 0.2, 0.1, 0.05, 0.01, 0]) {
  add(
    "reduction_boundary",
    `守方独立减伤乘区 ${m}：伤害线性缩放，0 ⇒ 0（0.01 仍可能剩 1 点，看 floor）`,
    defaults({ defender_independent_multiplier: m }),
  );
}
add(
  "reduction_boundary",
  "极小伤 × 99% 减伤：floor 后为 0（小伤害的减伤更容易归零）",
  defaults({ attack: 1, defense: 1500, power: 1, defender_independent_multiplier: 0.01 }),
);
add(
  "reduction_boundary",
  "effectivePowerPercent=+50：正值走威力乘区（×1.5，floor 有效威力），与负值路径不同",
  defaults({ power: 120, effective_power_percent: 50 }),
);
add(
  "reduction_boundary",
  "攻方属性 -50%：走倒数 1/(1+0.5)=0.667，不是线形 0.5（且永不归零）",
  defaults({ attack_modifier_percent: -50 }),
);
add(
  "reduction_boundary",
  "攻方属性 +50%：走线形 ×1.5（正负不对称）",
  defaults({ attack_modifier_percent: 50 }),
);
add(
  "reduction_boundary",
  "守方属性 -50%：守方值走倒数 0.667（守方降 ⇒ 伤害升），不是归零",
  defaults({ defense_modifier_percent: -50 }),
);

// ── 3. 连击逐段（段值是否相等 / 段数与合计口径）──
for (const hits of [2, 3, 4, 5, 6]) {
  add(
    "multi_hit",
    `hitCount=${hits}：k0 每段独立 floor 后求和，段值恒相等（公式层不含段间成长）`,
    defaults({ power: 60, hit_count: hits }),
  );
}
add(
  "multi_hit",
  "6 段 + extraDamage 13：附加伤害只加一次（不进每段）",
  defaults({ power: 60, hit_count: 6, extra_damage: 13 }),
);
add(
  "multi_hit",
  "3 段 × uses 2：先用段和，再整体乘 uses",
  defaults({ power: 60, hit_count: 3, uses: 2 }),
);
add(
  "multi_hit",
  "6 段 + 克制 0：每段 0，合计 0",
  defaults({ power: 60, hit_count: 6, effectiveness: 0 }),
);
add(
  "multi_hit",
  "6 段 + 每段 -50 乘区：每段减半后 floor，再求和",
  defaults({ power: 60, hit_count: 6, damage_multiplier_percents: [-50] }),
);
add(
  "multi_hit",
  "6 段极小伤：单段 floor 到 0 时，段数再多合计也是 0",
  defaults({ attack: 1, defense: 1500, power: 1, hit_count: 6 }),
);
add(
  "multi_hit",
  "6 段 + effectivePowerPercent=-50（倒数语义）：每段同值",
  defaults({ power: 60, hit_count: 6, effective_power_percent: -50 }),
);
add(
  "multi_hit",
  "段数 1（对照组）：同样输入下 total = per_hit",
  defaults({ power: 60, hit_count: 1 }),
);

function evaluate(input) {
  const opts = {
    flatPowerBonus: input.flat_power_bonus,
    effectivePowerPercent: input.effective_power_percent,
    powerPercent: input.power_percent,
    attackModifierPercent: input.attack_modifier_percent,
    defenseModifierPercent: input.defense_modifier_percent,
    hitCount: input.hit_count,
    extraDamage: input.extra_damage,
    uses: input.uses,
    displayMiscMultiplier: input.display_misc_multiplier,
    attackerIndependentMultiplier: input.attacker_independent_multiplier,
    defenderIndependentMultiplier: input.defender_independent_multiplier,
    damageMultiplierPercents: input.damage_multiplier_percents,
    attackerLevel: input.level,
  };
  const r = k0.damage(
    input.attack,
    input.defense,
    input.power,
    input.effectiveness,
    input.stab,
    opts,
  );
  return {
    total: r.min,
    per_hit: r.perHit,
    segments: r.segmentDamages,
    effective_power: r.effectivePower,
    attack: r.attack,
    defense: r.defense,
    source: "js-k0",
  };
}

const lines = cases.map((c) => JSON.stringify({ ...c, k0: evaluate(c) }));
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, lines.join("\n") + "\n");
console.log(
  `已写出 ${outPath}（${cases.length} 案）source_sha256=${sourceSha256} ` +
    `k0_mtime=${fs.statSync(k0Path).mtime.toISOString()}`,
);
