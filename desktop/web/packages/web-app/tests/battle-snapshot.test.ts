/**
 * 图鉴实战数据快照构造契约单测（ADR-124 P1，2026-10-15）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-snapshot.test.ts
 *
 * 背景：图鉴「实战数据」分区（`PetDetailPage.petsOfTeamSnapshot`）只认 `{pets:[…]}` 形状，
 * 逐只消费 `name / nature_name / trait_name / bloodline_type / bloodline_element /
 * skills[].name`。桌面助手结算此前不写快照 ⇒ 白名单收了 assistant_sim 但匹配恒 0 条。
 *
 * 覆盖：
 * - 最小宠物项键名与**省略口径**（未知字段整键省略，不落 false/0/空串假值 —— L1-019）
 * - 无技能 → 不写 `skills` 键（读侧不显示技能行，而不是空数组伪值）
 * - 空名单 → `undefined`（该侧无可用快照，读侧不显示）
 * - 读侧解析契约：本模块产物能按读侧方式逐键取出（含缺失键为 undefined 而非默认值）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { PetFormEntry } from '../src/data/petCatalog.ts';
import { buildSideSnapshotJson, minimalPetFromForm, petNamesOf } from '../src/core/battleSnapshot.ts';

/** 最小形态桩（本测消费 petName / formName / trait.name）。 */
function makeForm(petName: string, traitName?: string, formName = ''): PetFormEntry {
  return { petName, formName, trait: traitName ? { name: traitName } : null } as unknown as PetFormEntry;
}

test('minimalPetFromForm：只写已知字段（未知整键省略）', () => {
  const pet = minimalPetFromForm(makeForm('喵喵', '茂盛'), ['藤绞', '徒长']);
  assert.deepEqual(pet, {
    name: '喵喵',
    trait_name: '茂盛',
    skills: [{ name: '藤绞' }, { name: '徒长' }],
  });
  // 无来源字段不得出现（读侧据此显示为空，而非伪造默认值）
  assert.ok(!('nature_name' in pet));
  assert.ok(!('bloodline_type' in pet));
  assert.ok(!('bloodline_element' in pet));
});

test('minimalPetFromForm：形态名写 form_name（历史战报卡按形态取头像）', () => {
  const pet = minimalPetFromForm(makeForm('乌拉塔', '冰封', '极夜的样子'), []);
  assert.deepEqual(pet, { name: '乌拉塔', form_name: '极夜的样子', trait_name: '冰封' });
  // 默认形态没有 form_name 来源 → 整键省略，不写空串
  assert.ok(!('form_name' in minimalPetFromForm(makeForm('迪莫'), [])));
});

test('minimalPetFromForm：技能未观测 → 不写 skills 键（不产生空数组伪值）', () => {
  const pet = minimalPetFromForm(makeForm('喵喵'), []);
  assert.deepEqual(pet, { name: '喵喵' });
  assert.ok(!('skills' in pet));
});

test('buildSideSnapshotJson：空名单 → undefined（该侧无快照）', () => {
  assert.equal(buildSideSnapshotJson([]), undefined);
});

test('buildSideSnapshotJson：读侧逐键消费口径可解析', () => {
  const json = buildSideSnapshotJson([minimalPetFromForm(makeForm('喵喵', '茂盛'), ['藤绞'])]);
  assert.ok(json);
  // 读侧 PetsOfTeamSnapshot 等价解析：decoded.pets 必须是数组
  const decoded = JSON.parse(json!) as { pets?: Array<Record<string, unknown>> };
  assert.ok(Array.isArray(decoded.pets));
  assert.equal(decoded.pets!.length, 1);
  const p = decoded.pets![0];
  assert.equal(p.name, '喵喵');
  assert.equal(p.trait_name, '茂盛');
  // 读侧技能名提取：skills[].name 字符串
  const skills = (p.skills as Array<{ name?: unknown }>).map((s) => s.name);
  assert.deepEqual(skills, ['藤绞']);
  // 缺失键读侧得到 undefined（而非 '' / null / 0 —— 不伪造）
  assert.equal(p.nature_name, undefined);
  assert.equal(p.bloodline_type, undefined);
});

test('petNamesOf：过滤非字符串与空名（服务端只读 pets[].name）', () => {
  assert.deepEqual(petNamesOf([{ name: '喵喵' }, { name: '' }, { name: 42 }, {}]), ['喵喵']);
});
