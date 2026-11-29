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
import { generateRandomAiTeam } from '../src/core/randomTeamGenerator';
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
