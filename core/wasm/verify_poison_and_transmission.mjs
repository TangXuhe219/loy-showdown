// 毒层推断 / 传动号位探针冒烟（2026-10-19）：
// - battle_poison_probe：按引擎回合末公式（floor(maxHp×3%)×克制×偏振）反推层数；
// - battle_skill_board：4 技号位/传动/位置加成/后续预览（含替补只读查询）。
// 运行：node verify_poison_and_transmission.mjs（core/wasm 目录下）
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
glue.initSync({ module: readFileSync(path.join(wasmDir, 'battle-core_bg.wasm')) });

const mkSkill = (name, power, type, category, transmission = 0, energy = 2) => ({
  name, power, type, category, energy_cost: energy, transmission,
});
const mkPet = (name, skills, hp = 1000, traitName = null) => ({
  name,
  types: ['normal'],
  hp,
  attack: 100,
  magic_attack: 100,
  defense: 100,
  magic_defense: 100,
  speed: 100,
  ...(traitName ? { trait_name: traitName } : {}),
  skills,
});

const myPets = [
  mkPet('测试甲', [
    mkSkill('钢铁洪流', 100, 'steel', 'physical', 1),
    mkSkill('械斗', 80, 'steel', 'physical', 0),
    mkSkill('聚能', 0, 'normal', 'status', 0, 0),
    mkSkill('磁暴', 90, 'electric', 'magical', 0),
  ]),
  mkPet('测试乙', [
    mkSkill('械斗', 80, 'steel', 'physical', 1),
    mkSkill('钢铁洪流', 100, 'steel', 'physical', 0),
    mkSkill('聚能', 0, 'normal', 'status', 0, 0),
    mkSkill('磁暴', 90, 'electric', 'magical', 0),
  ]),
  // 特性覆写路径：贪心算法 = 1 号位传动 1（技能自身传动 0 也必须滚动）
  mkPet('测试丙', [
    mkSkill('械斗', 80, 'steel', 'physical', 0),
    mkSkill('钢铁洪流', 100, 'steel', 'physical', 0),
    mkSkill('聚能', 0, 'normal', 'status', 0, 0),
    mkSkill('磁暴', 90, 'electric', 'magical', 0),
  ], 800, '贪心算法'),
];
const enemyPets = [
  mkPet('敌方甲', [
    mkSkill('械斗', 80, 'steel', 'physical', 0),
    mkSkill('磁暴', 90, 'electric', 'magical', 0),
    mkSkill('聚能', 0, 'normal', 'status', 0, 0),
    mkSkill('钢铁洪流', 100, 'steel', 'physical', 0),
  ]),
];

glue.battle_start(
  JSON.stringify({
    my: { pets: myPets, current_idx: 0 },
    enemy: { pets: enemyPets, current_idx: 0 },
    my_current_idx: 0,
    enemy_current_idx: 0,
    home_side_idx: 0,
  }),
  'Free',
);

let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};

// ── 传动/号位探针（场上 + 替补）──
const boardRaw = glue.battle_skill_board('my', 0);
check(typeof boardRaw === 'string' && boardRaw.length > 0, '场上号位探针返回 JSON');
const board = JSON.parse(boardRaw ?? '{}');
check(board.skills?.length === 4, '号位面板 = 携带 4 技');
check(board.skills?.[0]?.name === '钢铁洪流', '1 号位 = 首技能');
check(board.skills?.[0]?.transmission === 1, '传动值随技能返回');
check(board.slotOrderFrozen === false, '场上宠不冻结号位');
check(board.skills?.[0]?.positionPowerBonus === 90, '1 号位钢铁洪流位置威力 +90');
check(
  JSON.stringify(board.previewOrders?.[0]) === JSON.stringify([1, 0, 2, 3]),
  '传动 1：下回合号位 [1,0,2,3]',
);
check(
  board.previewNames?.[0]?.[0] === '械斗' && board.previewNames?.[0]?.[1] === '钢铁洪流',
  '后续预览按技能名返回',
);

const benchRaw = glue.battle_skill_board('my', 1);
check(typeof benchRaw === 'string' && benchRaw.length > 0, '替补号位探针返回 JSON');
const bench = JSON.parse(benchRaw ?? '{}');
check(bench.isActive === false, '替补 isActive=false');
check(bench.slotOrderFrozen === true, '场下号位冻结（引擎只在场回合传动）');
check((bench.lastTransmissionChanges ?? []).length === 0, '场下不挂当前出战宠的传动变化');
check(bench.skills?.length === 4, '替补同样返回携带 4 技');
check(bench.previewOrders?.[0]?.[0] === 1, '替补上场初始号位 + 传动预览');
check(typeof board.turn === 'number', '号位面板含回合号（每回合实际校准锚）');
check(Array.isArray(board.lastTransmissionChanges), '号位面板含本回合实际传动变化');

// 特性覆写路径：贪心算法（1 号位传动 1）即使技能自身传动 0 也应在预览中滚动。
const traitBoard = JSON.parse(glue.battle_skill_board('my', 2) ?? '{}');
check(
  JSON.stringify(traitBoard.previewOrders?.[0]) === JSON.stringify([1, 0, 2, 3]),
  '特性传动覆写：贪心算法 1 号位 → 下回合 [1,0,2,3]',
);
check(traitBoard.transmissionConsumed === 0, '未开回合时累计传动为 0');

// ── 用户口径（2026-10-19）：传动只在**在场**回合开始前执行；场下号位冻结 ──
const benchOrderBefore = JSON.stringify(bench.order);
const action = JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false });
glue.battle_step_both(action, action);
let activeAfter = JSON.parse(glue.battle_skill_board('my', 0) ?? '{}');
let benchAfter = JSON.parse(glue.battle_skill_board('my', 1) ?? '{}');
if (JSON.stringify(activeAfter.order) === JSON.stringify(board.order)) {
  // 首步只结算当前回合：再走一步让下一回合 1.8 传动阶段执行。
  glue.battle_step_both(action, action);
  activeAfter = JSON.parse(glue.battle_skill_board('my', 0) ?? '{}');
  benchAfter = JSON.parse(glue.battle_skill_board('my', 1) ?? '{}');
}
check(
  JSON.stringify(activeAfter.order) === JSON.stringify([1, 0, 2, 3]),
  `在场宠回合开始传动：${JSON.stringify(board.order)} → ${JSON.stringify(activeAfter.order)}`,
);
check(
  JSON.stringify(benchAfter.order) === benchOrderBefore,
  `场下宠号位冻结：${benchOrderBefore} → ${JSON.stringify(benchAfter.order)}`,
);
check(benchAfter.slotOrderFrozen === true, '场下宠 slotOrderFrozen=true');
check((benchAfter.lastTransmissionChanges ?? []).length === 0, '场下不挂当前出战宠的传动变化');

// ── 毒层反推探针 ──
const probe0Raw = glue.battle_poison_probe('my', 0);
check(typeof probe0Raw === 'string' && probe0Raw.length > 0, '毒层探针返回 JSON');
const probe0 = JSON.parse(probe0Raw ?? '{}');
check(probe0.maxHp === 1000, '探针读取当前 maxHp');
check(probe0.perLayerDamage === 30, '单层毒伤 = floor(1000×3%) = 30');
const dmg3 = probe0.perLayerDamage * (probe0.totalTicks ?? 1) * 3;
const probe3 = JSON.parse(glue.battle_poison_probe('my', dmg3) ?? '{}');
check(probe3.inferredLayers === 3, `毒伤 ${dmg3} → 反推 3 层`);

// 敌方侧同口径（home=0 时 enemy=1）
const enemyProbe = JSON.parse(glue.battle_poison_probe('enemy', 30) ?? '{}');
check(enemyProbe.inferredLayers === 1, '敌方侧毒层反推同式（30 → 1 层）');

console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
