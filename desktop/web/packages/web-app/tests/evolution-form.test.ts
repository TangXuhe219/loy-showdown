/**
 * 正向进化目标形态派生（腾挪/保卫/好象坏象 数据管线；2026-09-25）。
 *
 * 口径：家族非首领形态按 evolutionStage 升序，取当前形态的**下一阶**；
 * 已是最终形态 → null。与 Kotlin `BattleTeamSpecBuilder` 同规则
 * （引擎 EvolutionForm 的唯一数据来源）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/evolution-form.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEvolutionForm } from '../src/data/petCatalog';

function form(overrides: Record<string, unknown>) {
  return {
    formId: 'f',
    familyId: 'fam1',
    petName: '棋棋',
    formName: '',
    formType: 'normal',
    evolutionStage: 0,
    primaryType: 'ground',
    secondaryType: null,
    baseStats: { hp: 100, attack: 100, magicAttack: 100, defense: 100, magicDefense: 100, speed: 100 },
    trait: { id: 1, name: '腾挪', description: '', iconId: null, effects: [], isEffectContainer: false },
    ...overrides,
  } as never;
}

test('buildEvolutionForm：家族链下一阶非首领形态（棋棋 → 棋绮后）', () => {
  const stages = [
    form({ formId: 'q1', petName: '棋棋', evolutionStage: 0, primaryType: 'ground' }),
    form({
      formId: 'q2',
      petName: '棋绮后',
      evolutionStage: 1,
      primaryType: 'ground',
      trait: { id: 2, name: '渗透', description: '', iconId: null, effects: [], isEffectContainer: false },
      baseStats: { hp: 200, attack: 150, magicAttack: 120, defense: 130, magicDefense: 120, speed: 110 },
    }),
  ];
  const ef = buildEvolutionForm(stages, stages[0]);
  assert.ok(ef, '棋棋应有正向进化目标');
  assert.equal(ef!.name, '棋绮后');
  assert.equal(ef!.trait_name, '渗透');
  assert.equal(ef!.type1, 'ground');
  assert.equal(ef!.hp, 200);
  assert.equal(ef!.speed, 110);
});

test('buildEvolutionForm：已是最终形态 → null', () => {
  const stages = [
    form({ formId: 'q1', evolutionStage: 0 }),
    form({ formId: 'q2', petName: '棋绮后', evolutionStage: 1 }),
  ];
  assert.equal(buildEvolutionForm(stages, stages[1]), null);
});

test('buildEvolutionForm：首领形态不参与链（从非首领集合派生）', () => {
  const stages = [
    form({ formId: 'q1', evolutionStage: 0 }),
    form({ formId: 'q2', petName: '棋绮后', evolutionStage: 1 }),
    form({ formId: 'q3', petName: '棋绮后首领', evolutionStage: 2, formType: 'leader' }),
  ];
  // 棋绮后（非首领最终形态）→ 下一阶是首领形态 → 被过滤 → null
  assert.equal(buildEvolutionForm(stages, stages[1]), null);
  // 棋棋 → 棋绮后（而非首领形态）
  const ef = buildEvolutionForm(stages, stages[0]);
  assert.equal(ef!.name, '棋绮后');
});

test('buildEvolutionForm：无家族/单形态 → null', () => {
  const single = [form({ formId: 'q1' })];
  assert.equal(buildEvolutionForm(single, single[0]), null);
  assert.equal(buildEvolutionForm(undefined, single[0]), null);
});
