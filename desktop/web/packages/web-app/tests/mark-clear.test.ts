/**
 * 清印记标记分类表 / 筛选依据单测（2026-09-13）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/mark-clear.test.ts
 *
 * 覆盖：
 * - MARK_CLEAR_BASIS：各方向依据清单内容与顺序（技能按 id 升序在前、特性在后）。
 * - MARK_CLEAR_BASIS_ALL：全方向并集去重（SELF → ENEMY → BOTH 序，覆盖全部条目名）。
 * - 分类表 ↔ 依据清单双向自洽不变量（构造依据清单的唯一真相源是条目表本身）。
 * - directionsForTrait / markClearTypesForForm：特性双参并集 + 技能反查 + 特性命中合并。
 * - 真实 pets.json 集成断言：标记与形态技能链同源（卡瓦重雪山形态）、
 *   家族内「部分形态持有清印记技能」基线、findSkillLearners 形态级去重。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { findSkillLearners, type PetFamily, type PetFormEntry } from '../src/data/petCatalog.ts';
import {
  MARK_CLEAR_BASIS,
  MARK_CLEAR_BASIS_ALL,
  MARK_CLEAR_SKILL_ENTRIES,
  MARK_CLEAR_TRAIT_ENTRIES,
  MARK_CLEAR_TYPES,
  directionsForTrait,
  markClearTypesForForm,
} from '../src/data/markClear.ts';

/** 构造仅含清印记判定所需字段的形态 fixture（技能链 / 主特性 / 首领特性）。 */
function formFixture(
  skillIds: number[],
  traitName: string | null = null,
  leaderTraitName: string | null = null,
): PetFormEntry {
  return {
    skills: skillIds.map((skillId) => ({ skillId })),
    trait: traitName ? { name: traitName } : null,
    leaderTraitName,
  } as unknown as PetFormEntry;
}

test('MARK_CLEAR_BASIS：各方向依据清单内容与顺序', () => {
  assert.deepEqual([...MARK_CLEAR_BASIS.SELF], ['焚尽']);
  assert.deepEqual([...MARK_CLEAR_BASIS.ENEMY], ['焚毁', '翅刃', '食腐', '拟寄生', '特殊清洁场景']);
  // 2026-11-05 数据包 2.0.64 换号后 id 升序：倾泻 7021170 < 吹散 7021190 < 焚烧烙印 7040500
  assert.deepEqual([...MARK_CLEAR_BASIS.BOTH], ['倾泻', '吹散', '焚烧烙印']);
});

test('MARK_CLEAR_BASIS：每个方向依据非空（选中态必有可呈现内容）', () => {
  for (const direction of MARK_CLEAR_TYPES) {
    assert.ok(MARK_CLEAR_BASIS[direction].length > 0, `${direction} 依据不应为空`);
  }
});

test('MARK_CLEAR_BASIS_ALL：全方向并集去重，覆盖全部条目名', () => {
  assert.deepEqual(new Set(MARK_CLEAR_BASIS_ALL), allEntryNames(), '并集应恰为全部条目名（去重）');
  assert.equal(new Set(MARK_CLEAR_BASIS_ALL).size, MARK_CLEAR_BASIS_ALL.length, '并集不得有重复项');
});

/** 全部分类表条目名（技能 + 特性），用于校验并集覆盖性。 */
function allEntryNames(): Set<string> {
  return new Set([
    ...Object.values(MARK_CLEAR_SKILL_ENTRIES).map((entry) => entry.name),
    ...Object.values(MARK_CLEAR_TRAIT_ENTRIES).map((entry) => entry.name),
  ]);
}

test('分类表 ↔ 依据清单双向自洽', () => {
  const entries = [
    ...Object.values(MARK_CLEAR_SKILL_ENTRIES),
    ...Object.values(MARK_CLEAR_TRAIT_ENTRIES),
  ];
  // 正向：条目的每个方向依据中都必须含该条目名
  for (const entry of entries) {
    assert.ok(entry.name.length > 0, '条目名不得为空');
    assert.ok(entry.directions.size > 0, `${entry.name} 至少要有一个方向`);
    for (const direction of entry.directions) {
      assert.ok(
        MARK_CLEAR_BASIS[direction].includes(entry.name),
        `${entry.name} 应出现在 ${direction} 依据中`,
      );
    }
  }
  // 反向：依据中的每个名字都必须有持有该方向的条目
  for (const direction of MARK_CLEAR_TYPES) {
    for (const name of MARK_CLEAR_BASIS[direction]) {
      assert.ok(
        entries.some((entry) => entry.name === name && entry.directions.has(direction)),
        `${direction} 依据 ${name} 应有对应条目`,
      );
    }
  }
});

test('directionsForTrait：主特性 / 首领特性并集，未命中返回空', () => {
  assert.deepEqual([...directionsForTrait('特殊清洁场景')], ['ENEMY']);
  assert.deepEqual([...directionsForTrait(null, '特殊清洁场景')], ['ENEMY']);
  assert.deepEqual([...directionsForTrait('特殊清洁场景', '特殊清洁场景')], ['ENEMY'], '同特性重复命中应去重');
  assert.equal(directionsForTrait('不存在的特性', null).size, 0);
  assert.equal(directionsForTrait(undefined).size, 0);
});

test('markClearTypesForForm：技能反查与特性命中合并', () => {
  // 倾泻(双方) + 焚尽(我方) → 叠加两个方向（焚尽真实 id = 7040680）
  assert.deepEqual([...markClearTypesForForm(formFixture([7021170, 7040680]))].sort(), ['BOTH', 'SELF']);
  // 敌方技能 + 敌方特性 → 同方向去重
  assert.deepEqual([...markClearTypesForForm(formFixture([7040470], '特殊清洁场景'))], ['ENEMY']);
  // 无命中技能与特性 → 空集
  assert.equal(markClearTypesForForm(formFixture([])).size, 0);
});

// ================= 真实 pets.json 集成断言（2026-09-13） =================
// 背景：速度线「清印记标记」按【形态】判定，而技能图鉴「学习该技能的精灵」曾按【家族】聚合，
// 用户因此在「卡瓦重·雪山形态」上观察到矛盾：图鉴显示该形态学了拟寄生，速度线却没有敌方清印记标记。
// 核查结论：pets.json 中雪山形态确实不含拟寄生（丢丢/卡卡虫/卡瓦重 三阶完全一致，属真实数据而非缺失），
// 速度线标记与形态技能链同源、判定无误；矛盾源于家族级聚合 + 跳转丢失形态参数（已修）。
// 以下断言锁定真实数据口径，防止技能池导入回归或聚合口径回退时静默漂移（L1-019 不留静默近似债）。

/** 真实 pets.json 的形态条目（仅声明断言所需字段）。 */
interface RawFormData {
  id: number;
  pet_name: string;
  form_name: string;
  evolution_stage?: number | null;
  trait?: { name: string } | null;
  skills?: Array<{ skill_id: number; learn_method?: string }>;
}

/** 真实 pets.json 的家族条目（`{"pets":[...]}` 顶层包裹）。 */
interface RawFamilyData {
  id: number;
  name: string;
  forms: RawFormData[];
}

/** 读取仓库内真实 pets.json（与运行时 `public/data/pets.json` 同一份）。 */
function loadRealCatalog(): RawFamilyData[] {
  const file = path.resolve(import.meta.dirname, '../public/data/pets.json');
  return (JSON.parse(readFileSync(file, 'utf8')) as { pets: RawFamilyData[] }).pets;
}

/** 真实 skills.json 的 id → 名称（守卫「清印记表换号」用）。 */
function loadRealSkillNames(): Map<number, string> {
  const file = path.resolve(import.meta.dirname, '../public/data/skills.json');
  const skills = (JSON.parse(readFileSync(file, 'utf8')) as {
    skills: Array<{ id: number; name: string }>;
  }).skills;
  return new Map(skills.map((s) => [s.id, s.name]));
}

/** 真实形态 → markClearTypesForForm 所需最小结构（与 formFixture 同构）。 */
function realFormEntry(form: RawFormData): PetFormEntry {
  return {
    skills: (form.skills ?? []).map((s) => ({ skillId: s.skill_id })),
    trait: form.trait ? { name: form.trait.name } : null,
    leaderTraitName: null,
  } as unknown as PetFormEntry;
}

/** 形态是否学习某技能。 */
const learns = (form: RawFormData, skillId: number) =>
  (form.skills ?? []).some((s) => s.skill_id === skillId);

test('真实数据：清印记表 id ↔ skills.json 名称一致（防数据包换号静默失配）', () => {
  // 2026-11-05 数据包 2.0.64 把吹散/拟寄生/焚尽的占位 id（7999xxx）换成了真实游戏 id；
  // 表未同步时速度线会静默少标记（本文件另两条真实数据断言随之变红）。此守卫直接
  // 锁「id 仍指向同名技能」，换号即红、不再靠人工发现（L1-019）。
  const names = loadRealSkillNames();
  for (const [id, entry] of Object.entries(MARK_CLEAR_SKILL_ENTRIES)) {
    const sid = Number(id);
    assert.equal(names.get(sid), entry.name, `清印记表 ${sid} 应指向「${entry.name}」`);
  }
});

test('真实数据：清印记标记与形态技能链同源（卡瓦重雪山形态无拟寄生 → 无敌方标记）', () => {
  const family = loadRealCatalog().find((f) => f.id === 46);
  assert.ok(family, '卡瓦重家族（id 46）应存在于 pets.json');
  const snow = family.forms.find((f) => f.form_name.includes('雪山'));
  assert.ok(snow, '卡瓦重应有雪山形态');

  // 学习面：雪山形态技能链不含拟寄生，同家族其余形态均含（形态级差异，非数据缺失）
  // 2026-11-05：拟寄生真实 id = 7130340（原占位 7999122 已随 2.0.64 数据包退役）
  assert.equal(learns(snow, 7130340), false, '雪山形态不应学习拟寄生');
  for (const other of family.forms.filter((f) => f.id !== snow.id)) {
    assert.equal(learns(other, 7130340), true, `${other.form_name} 应学习拟寄生`);
  }

  // 标记：与学习面同源 —— 雪山无任何清印记标记，其余三形态恰为敌方
  assert.equal(markClearTypesForForm(realFormEntry(snow)).size, 0, '雪山形态不应有清印记标记');
  for (const other of family.forms.filter((f) => f.id !== snow.id)) {
    assert.deepEqual(
      [...markClearTypesForForm(realFormEntry(other))].sort(),
      ['ENEMY'],
      `${other.form_name} 应仅有敌方清印记标记`,
    );
  }
});

test('真实数据：家族内「部分形态持有清印记技能」基线（6 条 · 防静默漂移）', () => {
  const pairs: string[] = [];
  for (const family of loadRealCatalog()) {
    for (const skillId of Object.keys(MARK_CLEAR_SKILL_ENTRIES).map(Number)) {
      const holders = family.forms.filter((f) => learns(f, skillId));
      if (holders.length === 0 || holders.length === family.forms.length) continue;
      const name = MARK_CLEAR_SKILL_ENTRIES[skillId].name;
      const forms = holders.map((f) => f.form_name).sort().join('+');
      pairs.push(`${name}#${family.id}:${forms}`);
    }
  }
  // 仅两种技能存在「同家族内部分形态持有」：拟寄生（丢丢/卡卡虫/卡瓦重 缺雪山）、
  // 焚尽（乌达/迷你乌/乌拉塔 缺极夜），且三阶形态名完全一致 → 属真实形态差异。
  // 若本断言变红：说明技能池导入回归或形态技能链被改动，需先人工核对再更新基线。
  assert.deepEqual(
    pairs.sort(),
    [
      '拟寄生#44:沙地附近的样子+火山附近的样子+草地附近的样子',
      '拟寄生#45:沙地附近的样子+火山附近的样子+草地附近的样子',
      '拟寄生#46:沙地附近的样子+火山附近的样子+草地附近的样子',
      '焚尽#258:极昼的样子',
      '焚尽#259:极昼的样子',
      '焚尽#260:极昼的样子',
    ].sort(),
  );
});

test('真实数据：findSkillLearners 按形态去重（卡瓦重拟寄生 → 3 个形态，而非 1 个家族）', () => {
  const catalog = loadRealCatalog().map(
    (family) =>
      ({
        id: family.id,
        name: family.name,
        forms: family.forms.map((form) => ({
          formId: form.id,
          petName: form.pet_name,
          formName: form.form_name,
          evolutionStage: form.evolution_stage ?? 1,
          skills: (form.skills ?? []).map((s) => ({
            skillId: s.skill_id,
            learnMethod: s.learn_method ?? 'level_up',
          })),
        })),
      }) as unknown as PetFamily,
  );

  const learners = findSkillLearners(catalog, 7130340);
  const kawazhong = learners.all.filter((l) => l.family.id === 46);
  // 家族级去重回退会让这里只剩 1 条，本断言即为其回归防护
  assert.equal(kawazhong.length, 3, '卡瓦重应恰好 3 个形态学习拟寄生');
  assert.deepEqual(
    kawazhong.map((l) => l.form.formName).sort(),
    ['沙地附近的样子', '火山附近的样子', '草地附近的样子'].sort(),
  );
  assert.ok(
    !learners.all.some((l) => l.form.formId === 110),
    '雪山形态（formId 110）不应出现在学习者列表中',
  );
});
