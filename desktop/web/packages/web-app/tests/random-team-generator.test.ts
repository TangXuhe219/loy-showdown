/**
 * AI 随机队伍生成器形态口径（2026-10-15 用户反馈「AI 选精灵总是非最高阶的精灵」）。
 *
 * 口径：候选池走 `chainFinalFamilies` 链级收敛——每链只留常驻最高阶
 * （normalMaxStage 最高的图鉴条目）、排除首领形态；AI 队不得出现基础/中间
 * 阶形态，也不得出现首领形态（战斗内临时进化，不可携带）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/random-team-generator.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateRandomAiTeam, buildRandomPetPool, maybeBuildRandomPetPool, CARNIVAL_TRAIT_NAME } from '../src/core/randomTeamGenerator';
import { calculatePetStats, parseNatureModifier } from '../src/wasm/damageCore';
import { NATURES } from '../src/data/teamStore';
import type { PetFamily, PetFormEntry } from '../src/data/petCatalog';
import type { SkillEntry } from '../src/data/skillCatalog';

/** 构造最小形态（generateRandomAiTeam 只消费 name/types/baseStats/trait/skills）。 */
function form(petName: string, formType: string, stage: number): PetFormEntry {
  return {
    formId: petName,
    petName,
    formName: '',
    formType,
    primaryType: 'normal',
    secondaryType: null,
    baseStats: { hp: 100, attack: 50, magicAttack: 50, defense: 50, magicDefense: 50, speed: 50 },
    trait: null,
    skills: [{ skillId: 1, learnMethod: 'level_up' }],
    evolutionStage: stage,
  } as unknown as PetFormEntry;
}

function family(id: number, familyId: string, main: PetFormEntry, normalMaxStage: number): PetFamily {
  return {
    id,
    name: main.petName,
    familyId,
    mainForm: main,
    forms: [main],
    formCount: 1,
    statTotal: 350,
    normalMaxStage,
  } as unknown as PetFamily;
}

const skills = new Map<number, SkillEntry>([
  [1, { id: 1, name: '撞击', type: 'normal', category: 'physical', costBase: 2 } as unknown as SkillEntry],
]);

test('AI 队只出链最高阶形态，不出基础/中间阶', () => {
  // 链 A：基础 → 二阶；链 B：单阶；链 C：基础 → 三阶。
  // normalMaxStage = 该图鉴条目自身普通形态最大阶（loadPetCatalog 预计算口径）。
  const catalog = [
    family(1, 'chain_a', form('草头鸭', 'default', 1), 1),
    family(2, 'chain_a', form('草头鸭王', 'default', 2), 2),
    family(3, 'chain_b', form('独角兔', 'default', 1), 1),
    family(4, 'chain_c', form('阿米亚特', 'default', 1), 1),
    family(5, 'chain_c', form('阿米亚王', 'default', 3), 3),
  ];
  for (let round = 0; round < 50; round++) {
    const team = generateRandomAiTeam(catalog, skills, 3, 2);
    assert.equal(team.length, 3);
    const names = team.map((p) => p.name as string);
    assert.ok(!names.includes('草头鸭'), `低阶形态入队: ${names.join(',')}`);
    assert.ok(!names.includes('阿米亚特'), `低阶形态入队: ${names.join(',')}`);
    assert.ok(names.includes('草头鸭王') || names.includes('独角兔') || names.includes('阿米亚王'));
  }
});

test('首领形态条目不入池', () => {
  const catalog = [
    family(1, 'chain_a', form('迪莫', 'default', 1), 1),
    // 首领形态条目（战斗内临时进化）：即便排在链首也不得入队。
    family(2, 'chain_b', form('圣草迪莫', 'leader', 2), 1),
    family(3, 'chain_c', form('独角兔', 'default', 1), 1),
    family(4, 'chain_d', form('小鼠獭', 'default', 1), 1),
    family(5, 'chain_e', form('绿翼鸟', 'default', 1), 1),
    family(6, 'chain_f', form('蒲公英', 'default', 1), 1),
    family(7, 'chain_g', form('拉特', 'default', 1), 1),
    family(8, 'chain_h', form('加灵', 'default', 1), 1),
  ];
  for (let round = 0; round < 50; round++) {
    const names = generateRandomAiTeam(catalog, skills, 6, 2).map((p) => p.name as string);
    assert.ok(!names.includes('圣草迪莫'), `首领形态入队: ${names.join(',')}`);
  }
});

test('同链只出一只（链级家族唯一）', () => {
  const catalog = [
    family(1, 'chain_a', form('草头鸭', 'default', 1), 1),
    family(2, 'chain_a', form('草头鸭王', 'default', 2), 2),
    family(3, 'chain_b', form('独角兔', 'default', 1), 1),
    family(4, 'chain_c', form('阿米亚王', 'default', 3), 3),
    family(5, 'chain_d', form('小鼠獭', 'default', 1), 1),
  ];
  for (let round = 0; round < 50; round++) {
    const team = generateRandomAiTeam(catalog, skills, 4, 2);
    assert.equal(team.length, 4, '每链一只 ⇒ 4 条链出满 4 只');
  }
});

/** —— 「狂欢开始」随机精灵池（issue #522 契约，2026-12-26）—— */

/** 8 条独立链的目录（链级收敛后 ≥8 只候选，满足 6 只池）。 */
function poolCatalog(): PetFamily[] {
  return ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'].map((name, i) =>
    family(i + 1, `chain_${name}`, form(name, 'default', 1), 1),
  );
}

test('池候选携带培养字段且面板与公式同源（issue #522 契约）', () => {
  const catalog = poolCatalog();
  const pool = buildRandomPetPool(catalog, skills, 6);
  assert.equal(pool.length, 6, '默认 6 = 双方舟各 3');
  const names = pool.map((p) => p.name as string);
  assert.equal(new Set(names).size, names.length, '候选不重复');
  const sixKeys = ['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'] as const;
  for (const p of pool) {
    // ivs：六项 0~60 整数（公式个体值内部值域）
    const ivs = p.ivs as Record<string, number>;
    for (const k of sixKeys) {
      assert.ok(Number.isInteger(ivs[k]) && ivs[k] >= 0 && ivs[k] <= 60, `ivs.${k} 应为 0~60 整数`);
    }
    // nature_name：来自 NATURES 表（或 null 兜底）
    const nature = p.nature_name as string | null;
    assert.ok(nature === null || NATURES.includes(nature), `性格应来自 NATURES：${nature}`);
    // base_stats：候选形态种族值（snake_case 六键）
    const fam = catalog.find((f) => f.mainForm.petName === p.name)!;
    assert.deepEqual(
      p.base_stats,
      { hp: 100, attack: 50, magic_attack: 50, defense: 50, magic_defense: 50, speed: 50 },
      'base_stats = 形态种族值',
    );
    // 面板 = calculatePetStats(种族值, ivs, 性格)——与 toWasmPetForm 同一条 wasm 公式
    const ivStats = {
      hp: ivs.hp,
      attack: ivs.attack,
      magicAttack: ivs.magic_attack,
      defense: ivs.defense,
      magicDefense: ivs.magic_defense,
      speed: ivs.speed,
    };
    const expected = calculatePetStats(fam.mainForm.baseStats, ivStats, parseNatureModifier(nature)) as Record<string, number>;
    assert.equal(p.hp, expected.hp, '面板 HP 应与公式同源');
    assert.equal(p.attack, expected.attack, '面板物攻应与公式同源');
    assert.equal(p.magic_attack, expected.magicAttack, '面板魔攻应与公式同源');
    assert.equal(p.defense, expected.defense, '面板物防应与公式同源');
    assert.equal(p.magic_defense, expected.magicDefense, '面板魔防应与公式同源');
    assert.equal(p.speed, expected.speed, '面板速度应与公式同源');
    // 技能：白名单可学技（夹具仅撞击）；等级 60 口径
    assert.equal(p.level, 60);
    assert.ok(Array.isArray(p.skills) && (p.skills as unknown[]).length > 0, '候选应携带技能');
  }
});

test('池候选 JSON 往返培养字段存活（Rust serde 契约对侧）', () => {
  const pool = buildRandomPetPool(poolCatalog(), skills, 3);
  const round = JSON.parse(JSON.stringify({ random_pet_pool: pool })) as {
    random_pet_pool: Array<Record<string, unknown>>;
  };
  assert.equal(round.random_pet_pool.length, pool.length);
  for (const p of round.random_pet_pool) {
    const ivs = p.ivs as Record<string, number>;
    assert.ok(ivs && Number.isInteger(ivs.hp) && ivs.hp >= 0 && ivs.hp <= 60, '往返后 ivs 应存活');
    assert.ok('nature_name' in p, '往返后 nature_name 键应存在（None 也保留键位）');
    assert.ok(p.base_stats, '往返后 base_stats 应存活');
  }
});

test('无「狂欢开始」持有者不构建池；有持有者才注入', () => {
  const catalog = poolCatalog();
  assert.deepEqual(
    maybeBuildRandomPetPool([{ trait_name: null }, { trait_name: '引燃' }], catalog, skills),
    [],
    '无持有者 → 空池（调用方省略 random_pet_pool 键）',
  );
  const holder = maybeBuildRandomPetPool([{ trait_name: CARNIVAL_TRAIT_NAME }], catalog, skills);
  assert.equal(holder.length, 6, '单持有者 → 6 只候选（双舟余量无害）');
});
