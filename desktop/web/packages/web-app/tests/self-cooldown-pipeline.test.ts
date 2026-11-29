// 技能自带冷却（skills.self_cooldown）前端透传回归（2026-09-25 新增）。
//
// 背景：官方技能表 `cd_round` 存在但大体未填（入梦官方记录 = 0，官方文本却写
// 「冷却2回合」），故改用自建列 `skills.self_cooldown`（面板回合数）承载，
// 经 `skills.json` → `skillCatalog` → `teamToWasm` / `teamToServerSpec` 上报引擎。
//
// 本用例锁两件事（均为「点错即静默失效」型缺陷的守门）：
// 1. 图鉴条目 → 服务端技能规格：`self_cooldown` 必须按真值上报（硬编码 0 会让
//    联机对战入梦永不进冷却）；
// 2. 图鉴条目 → 本地对战（WASM）技能：同一字段同口径上报。
// 反向锚：未声明该字段的技能 → 0（与原行为逐位一致）。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SkillEntry } from '../src/data/skillCatalog';
import { skillToServerSpec } from '../src/core/teamToServerSpec';
import { toWasmPetForm } from '../src/core/teamToWasm';

/** 构造一个最小可用的图鉴条目（字段口径对齐 skills.json）。 */
function entry(over: Partial<SkillEntry>): SkillEntry {
  return {
    id: 7999126,
    gameSkillId: 7999126,
    skillUid: 'selfcd0000000001',
    name: '入梦',
    type: 'ghost',
    category: 'status',
    usage: 'active',
    costBase: 5,
    costTurnReduction: 0,
    power: null,
    priority: 0,
    description: '敌方下回合回复的能量-5，冷却2回合。',
    maxHits: null,
    transmission: 0,
    isChargeSkill: false,
    isCombo: false,
    isInterrupt: false,
    isCommon: false,
    hasBurst: false,
    isSwift: false,
    qiaoBianScope: null,
    selfCooldown: 0,
    hasAdditionalEffects: false,
    counterType: 'none',
    counterDamageMultiplier: 1,
    counterPowerBonus: 0,
    counterHitMultiplier: 1,
    counterHitOverride: null,
    defenseDamageReduction: 0,
    counterTypeLabel: '无',
    ...over,
  } as SkillEntry;
}

test('skillToServerSpec 上报技能自带冷却真值（入梦 = 2）', () => {
  const spec = skillToServerSpec(entry({ selfCooldown: 2 }));
  assert.equal(spec.self_cooldown, 2, '联机对战契约必须携带自带冷却（否则入梦永不进冷却）');
  assert.equal(spec.name, '入梦');
});

test('skillToServerSpec 未声明自带冷却 → 0（旧数据/普通技能逐位不变）', () => {
  const spec = skillToServerSpec(entry({ name: '背袭', selfCooldown: 0 }));
  assert.equal(spec.self_cooldown, 0);
});

test('本地对战（WASM）技能同样携带自带冷却', () => {
  const skill = entry({ selfCooldown: 2 });
  const form = {
    formUid: 'form00000000001',
    petName: '幻影蝶',
    formName: '平常的样子',
    primaryType: 'ghost',
    secondaryType: null,
    baseStats: { hp: 100, attack: 100, magicAttack: 100, defense: 100, magicDefense: 100, speed: 100 },
    trait: null,
  } as unknown as Parameters<typeof toWasmPetForm>[0];
  // 空技能配置 → 引擎撞击兜底（不带入自选技能）；此处只验证带技能路径的字段
  const pet = toWasmPetForm(form, null, new Map([[skill.id, skill]]), undefined, null, [skill.id]);
  const skills = (pet as { skills: Array<Record<string, unknown>> }).skills;
  assert.equal(skills.length, 1, '应带入所选技能');
  assert.equal(skills[0].self_cooldown, 2, 'WASM 契约必须携带自带冷却');
});
