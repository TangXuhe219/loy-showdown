/**
 * 对位分析「首次计算」优化批单测（2026-10-11 · ADR-096 后续）。
 *
 * 运行（Node 24 原生 TS 类型擦除）：
 *   node --import ./tests/ts-resolve-hook.mjs --test tests/matchup-chunked.test.ts
 *
 * 优化内容与覆盖：
 * ① WASM 调用去重：preview 一次返回攻击方**全部技能**行——原实现「每技能 × 每防守
 *    性格」重复调用同一组合只取一行；新实现「每防守性格 × 每攻击类别」只调一次。
 *    断言：调用计数 = 性格数 × 类别数（而非 技能数 × 性格数），且择优结果不变。
 * ② 抵抗性格取最小语义保留：桩按防守方 HP 差异化伤害（HP 越高伤害越低 ⇒ HP+ 性格
 *    为最优抵抗），断言最优技能伤害 = 全部性格中的最小值。
 * ③ 分帧 chunked 入口结果与同步版逐字段一致 + 进度回调触发（yieldEveryMs: 0 强制逐链）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { __setBattleWasmForTests } from '../src/wasm/battleCore';
import { calculatePetStats, neutralNature, type NatureModifier } from '../src/wasm/damageCore';

import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';
import {
  analyzeAllMatchups,
  analyzeAllMatchupsChunked,
} from '../src/core/matchupAnalyzer.ts';

// ---------- 构造辅助 ----------

const STATS = { hp: 100, attack: 100, magicAttack: 100, defense: 100, magicDefense: 100, speed: 100 };

function makeSkill(id: number, name: string, category: 'physical' | 'magical'): SkillEntry {
  return {
    id,
    name,
    type: 'normal',
    category,
    costBase: 3,
    power: 80,
    priority: 0,
  } as unknown as SkillEntry;
}

function makeForm(overrides: Partial<PetFormEntry> = {}): PetFormEntry {
  return {
    formId: 1,
    pokedexNo: 1,
    petName: '占位精灵',
    formName: '',
    formType: 'default',
    primaryType: 'normal',
    secondaryType: null,
    baseStats: { ...STATS },
    evolutionStage: 1,
    isPrimaryForm: true,
    skills: [],
    ...overrides,
  } as PetFormEntry;
}

function makeFamily(id: number, chain: string, name: string, forms: PetFormEntry[]): PetFamily {
  return { id, name, familyId: chain, mainForm: forms[0], forms, formCount: forms.length } as PetFamily;
}

/** 技能伤害表（桩按技能名查）；伤害随防守方 HP 递减（HP+ 性格 = 最优抵抗） */
let damageByName: Map<string, number> = new Map();
let previewCalls = 0;

__setBattleWasmForTests({
  battle_preview_damage_between: (snapJson: string) => {
    previewCalls++;
    const snap = JSON.parse(snapJson) as {
      my: { pets: Array<{ skills: Array<{ name: string }> }> };
      enemy: { pets: Array<{ hp: number }> };
    };
    const pet = snap.my.pets[0];
    const defenderHp = snap.enemy.pets[0]?.hp ?? 1;
    return JSON.stringify(
      (pet?.skills ?? []).map((s) => ({
        name: s.name,
        power: 0,
        type: 'normal',
        category: 'physical',
        // HP 越高的抵抗性格 snap 伤害越低 ⇒ 三性格取最小 = HP+ 性格的值
        damage: Math.round((damageByName.get(s.name) ?? 0) * (300 / defenderHp)),
        hp_percent: 0,
        is_choice_skill: false,
      })),
    );
  },
});

// ---------- 夹具 ----------

const SKILL_A = makeSkill(9101, '技能甲', 'physical');
const SKILL_B = makeSkill(9102, '技能乙', 'physical');
const SKILL_C = makeSkill(9103, '技能丙', 'magical');
const SKILL_MAP = new Map<number, SkillEntry>([
  [SKILL_A.id, SKILL_A],
  [SKILL_B.id, SKILL_B],
  [SKILL_C.id, SKILL_C],
]);

/** subject：单物理技能 */
const subject = makeFamily(10, 'family_10', '我方精灵', [
  makeForm({ formId: 1001, pokedexNo: 10, petName: '我方精灵', skills: [{ skillId: SKILL_A.id, learnMethod: 'level_up' }] }),
]);
/** 敌方：2 物理 + 1 魔法（验证按类别去重） */
const enemy = makeFamily(11, 'family_11', '对手精灵', [
  makeForm({
    formId: 1101,
    pokedexNo: 11,
    petName: '对手精灵',
    skills: [
      { skillId: SKILL_A.id, learnMethod: 'level_up' },
      { skillId: SKILL_B.id, learnMethod: 'level_up' },
      { skillId: SKILL_C.id, learnMethod: 'level_up' },
    ],
  }),
]);
const CATALOG: PetFamily[] = [subject, enemy];

/** HP+ 抵抗性格下防守方 snap 的 HP（测试 ② 的最小值锚点） */
const HP_PLUS_NATURE: NatureModifier = { increased: 'hp', decreased: null };
function defenderIvs() {
  return { hp: 60, attack: 0, magicAttack: 0, defense: 60, magicDefense: 60, speed: 60 };
}

// ---------- 断言 ----------

test('去重：调用次数 = 防守性格数 × 攻击类别数（非 技能数 × 性格数）', () => {
  damageByName = new Map([
    [SKILL_A.name, 900],
    [SKILL_B.name, 1500],
    [SKILL_C.name, 1200],
  ]);
  previewCalls = 0;

  const summary = analyzeAllMatchups(subject, subject.mainForm, CATALOG, SKILL_MAP);

  // subject(1 物理) → enemy：3 性格 × 1 类别 = 3 次
  // enemy(2 物理 + 1 魔法) → subject：3 性格 × 2 类别 = 6 次；合计 9
  // 旧算法：subject 1×3 + enemy 3×3 = 12 次（技能数 × 性格数）
  assert.equal(previewCalls, 9, '每「防守性格 × 攻击类别」只应调用一次 preview');
  assert.ok(previewCalls < 12, '必须少于旧算法的 技能数×性格数 调用量');
});

test('去重后择优语义不变：最优技能 = 各抵抗性格最小伤害中的最大者', () => {
  damageByName = new Map([
    [SKILL_A.name, 900],
    [SKILL_B.name, 1500],
    [SKILL_C.name, 1200],
  ]);
  const summary = analyzeAllMatchups(subject, subject.mainForm, CATALOG, SKILL_MAP);
  const row = [...summary.predators, ...summary.preys, ...summary.neutrals][0];

  // 敌我同 STATS：桩伤害 = 基数 × 300 / defenderHp，同防守 snap 下基数序即伤害序
  // ⇒ 敌方 3 技能（甲900/乙1500/丙1200）最优 = 技能乙；我方唯一技能 = 技能甲
  assert.equal(row.defenderBestSkillName, SKILL_A.name, '我方（defender 侧）最佳技能 = 唯一技能甲');
  assert.equal(row.attackerBestSkillName, SKILL_B.name, '敌方（attacker 侧）3 技能最优 = 技能乙');

  // 最小值锚点：防守方 HP+ 性格 snap 的 HP（最优抵抗 ⇒ 三性格中的最小伤害）
  const hpPlus = calculatePetStats(enemy.mainForm.baseStats, defenderIvs(), HP_PLUS_NATURE).hp;
  const neutral = calculatePetStats(enemy.mainForm.baseStats, defenderIvs(), neutralNature()).hp;
  assert.ok(hpPlus > neutral, '夹具前提：HP+ 性格 HP 应高于中性');
  const expectedMyDamage = Math.round((900 * 300) / hpPlus);
  const expectedEnemyDamage = Math.round((1500 * 300) / hpPlus);
  assert.equal(row.defenderToAttackerDamage, expectedMyDamage, '我方伤害应为最优抵抗（HP+）下的最小值');
  assert.equal(row.attackerToDefenderDamage, expectedEnemyDamage, '敌方伤害同理取最优抵抗下的最小值');
});

test('分帧 chunked：结果与同步版逐字段一致 + 进度回调逐链触发', async () => {
  damageByName = new Map([
    [SKILL_A.name, 900],
    [SKILL_B.name, 1500],
    [SKILL_C.name, 1200],
  ]);
  const syncResult = analyzeAllMatchups(subject, subject.mainForm, CATALOG, SKILL_MAP);

  const progressPoints: Array<{ done: number; total: number }> = [];
  const chunked = await analyzeAllMatchupsChunked(subject, subject.mainForm, CATALOG, SKILL_MAP, {
    yieldEveryMs: 0, // 强制逐链让出 + 回调（小夹具下 40ms 阈值不会触发）
    onProgress: (done, total) => progressPoints.push({ done, total }),
  });

  assert.deepEqual(chunked, syncResult, 'chunked 与同步版结果必须逐字段一致');
  assert.ok(progressPoints.length >= 1, '进度回调必须触发（yieldEveryMs=0 逐链）');
  const last = progressPoints[progressPoints.length - 1];
  assert.equal(last.done, last.total, '最后一个进度点应到达全部链');
  assert.equal(last.total, 1, '夹具 = 1 条敌方链');
});
